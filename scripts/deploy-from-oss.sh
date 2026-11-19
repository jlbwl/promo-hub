#!/usr/bin/env bash
# 从阿里云 OSS 内网拉取发布产物并部署（替代 CI 直连 SCP）
#
# 由 GitHub Actions 通过 ssh-action 触发，依赖的变量：
#   GIT_SHA                 本次提交，产物路径 deploy/{module}/{GIT_SHA}.tar.gz
#   OSS_BUCKET              Bucket 名称
#   OSS_INTERNAL_ENDPOINT   ECS 内网 endpoint（必须是 -internal 域名）
#   OSS_PREFIX              对象前缀，默认 deploy
#   OSS_ECS_RAM_ROLE        ECS 实例 RAM 角色名（只读 GetObject），默认 EcsOssReadRole
#
# 凭据只使用 ECS 实例 RAM 角色（STS 临时凭证），不再读取任何 AK/SK；取不到凭证直接失败。
#
# 产物结构与原 scp 方案保持一致：incoming/{module}/{module}-dist/...
# 解压后交给 deploy-remote.sh 完成 release 组装、current 切换、迁移、重启与失败回滚。
set -Eeuo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/www/wwwroot/promo-hub}"
GIT_SHA="${GIT_SHA:?缺少 GIT_SHA}"
OSS_BUCKET="${OSS_BUCKET:?缺少 OSS_BUCKET}"
OSS_INTERNAL_ENDPOINT="${OSS_INTERNAL_ENDPOINT:?缺少 OSS_INTERNAL_ENDPOINT}"
OSS_PREFIX="${OSS_PREFIX:-deploy}"
INCOMING_DIR="$DEPLOY_DIR/incoming"
STAGING_DIR="$DEPLOY_DIR/.oss-staging/$GIT_SHA"
META_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODULES=(admin manager user api shared)
DOWNLOAD_TIMEOUT=900

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }
die() { log "❌ $*" >&2; exit 1; }

# 强制内网 endpoint：公网 endpoint 会把流量绕出 VPC，失去内网免流量与低延迟的意义
case "$OSS_INTERNAL_ENDPOINT" in
  *-internal.*) ;;
  *) die "OSS_INTERNAL_ENDPOINT 必须是内网 endpoint（含 -internal）：$OSS_INTERNAL_ENDPOINT" ;;
esac

command -v ossutil >/dev/null 2>&1 || die "ossutil 不存在（应先由 CI 引导步骤安装）"
command -v flock >/dev/null 2>&1 || die "flock 不存在"

# 本脚本依赖 ossutil 1.7.x 的参数（--mode EcsRamRole / --retry-times），2.x 语法不兼容
OSSUTIL_VER="$(ossutil --version 2>/dev/null | head -n 1 || true)"
case "$OSSUTIL_VER" in
  *1.7*) ;;
  *) die "需要 ossutil 1.7.x（当前：${OSSUTIL_VER:-未知}）。2.x 的鉴权参数写法不同，本脚本未适配，请安装 1.7.18" ;;
esac

mkdir -p "$DEPLOY_DIR" "$INCOMING_DIR"
exec 9>"$DEPLOY_DIR/.deploy.lock"
flock -n 9 || die "另一个发布正在进行（$DEPLOY_DIR/.deploy.lock 被占用）"

cleanup_staging() {
  rm -rf "$STAGING_DIR"
  rmdir "$(dirname "$STAGING_DIR")" 2>/dev/null || true
}

on_exit() {
  local rc=$?
  cleanup_staging
  if [ "$rc" -ne 0 ]; then
    log "❌ 发布失败（rc=${rc}），已清理本次暂存"
    log "ℹ️ current=$(readlink "$DEPLOY_DIR/current" 2>/dev/null || echo 未知)（deploy-remote.sh 内部已按自身逻辑回滚）"
  fi
}
trap on_exit EXIT

# 凭据：仅使用 ECS 实例 RAM 角色（STS 临时凭证）。
# ossutil 1.7.x 的角色名参数是 --ecs-role-name（--ram-role-name 不存在，只有 RamRoleArn 模式用的 --ram-role-arn）
OSS_RAM_ROLE="${OSS_ECS_RAM_ROLE:-EcsOssReadRole}"
OSS_AUTH=(--mode EcsRamRole --ecs-role-name "$OSS_RAM_ROLE")

# 预检：先确认元数据服务能取到该角色的 STS 凭证，把「角色/凭证问题」与「对象不存在」区分开
META_CRED_BASE="http://100.100.100.200/latest/meta-data/ram/security-credentials"
ROLE_LIST="$(curl -fsS --max-time 5 "$META_CRED_BASE" 2>/dev/null || true)"
if [ -z "$ROLE_LIST" ]; then
  die "无法从实例元数据服务（$META_CRED_BASE）获取 RAM 角色：请确认本机是 ECS 实例、已绑定实例 RAM 角色，且可访问 100.100.100.200"
fi
if ! printf '%s\n' "$ROLE_LIST" | grep -qx -- "$OSS_RAM_ROLE"; then
  die "RAM 角色 $OSS_RAM_ROLE 未绑定到本实例；当前可用角色：$(printf '%s' "$ROLE_LIST" | tr '\n' ' ')"
fi
CRED_JSON="$(curl -fsS --max-time 5 "$META_CRED_BASE/$OSS_RAM_ROLE" 2>/dev/null || true)"
CRED_CODE="$(printf '%s' "$CRED_JSON" | sed -n 's/.*"Code"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
if [ "$CRED_CODE" != "Success" ]; then
  die "角色 $OSS_RAM_ROLE 的 STS 临时凭证获取失败（Code=${CRED_CODE:-无响应}）：请检查角色是否被删除、信任策略是否为 ecs.aliyuncs.com、实例绑定是否生效"
fi
log "🔐 已获取实例 RAM 角色 $OSS_RAM_ROLE 的 STS 临时凭证"

download() {
  local module="$1" dest="$2" attempt
  for attempt in 1 2 3; do
    log "⬇️  ${module}（第 ${attempt} 次）"
    if timeout "$DOWNLOAD_TIMEOUT" ossutil cp -f \
      "oss://$OSS_BUCKET/$OSS_PREFIX/$module/$GIT_SHA.tar.gz" "$dest" \
      -e "$OSS_INTERNAL_ENDPOINT" "${OSS_AUTH[@]}" --retry-times 10 >/dev/null; then
      [ -s "$dest" ] || die "$module 下载为空文件"
      tar -tzf "$dest" >/dev/null || die "$module 包损坏"
      return 0
    fi
    [ "$attempt" = "3" ] && die "$module 三次下载均失败"
    log "⚠️  $module 下载失败，10s 后重试"
    sleep 10
  done
}

log "== 1/4 下载产物（OSS 内网）=="
rm -rf "$STAGING_DIR"
mkdir -p "$STAGING_DIR"
for module in "${MODULES[@]}"; do
  download "$module" "$STAGING_DIR/$module.tar.gz"
done

log "== 2/4 安装部署脚本 =="
mkdir -p "$DEPLOY_DIR/deploy" "$DEPLOY_DIR/config"
install -m 755 "$META_ROOT/scripts/deploy-remote.sh" "$DEPLOY_DIR/deploy/deploy-remote.sh"
install -m 755 "$META_ROOT/scripts/db-backup.sh" "$DEPLOY_DIR/deploy/db-backup.sh"
if [ -f "$META_ROOT/config/nginx.conf.template" ]; then
  install -m 644 "$META_ROOT/config/nginx.conf.template" "$DEPLOY_DIR/config/nginx.conf.template"
fi

log "== 3/4 解压到 incoming =="
for module in "${MODULES[@]}"; do
  rm -rf "$INCOMING_DIR/$module"
  mkdir -p "$INCOMING_DIR/$module"
  tar xzf "$STAGING_DIR/$module.tar.gz" -C "$INCOMING_DIR/$module"
  log "✅ incoming/$module 就绪"
done

[ -f "$INCOMING_DIR/admin/admin-dist/index.html" ] || die "admin 产物结构异常"
[ -f "$INCOMING_DIR/manager/manager-dist/index.html" ] || die "manager 产物结构异常"
[ -f "$INCOMING_DIR/user/user-dist/index.html" ] || die "user 产物结构异常"
{ [ -f "$INCOMING_DIR/api/api-dist/index.js" ] || [ -f "$INCOMING_DIR/api/api-dist/dist/index.js" ]; } \
  || die "api 产物结构异常"
{ [ -f "$INCOMING_DIR/shared/shared-dist/package.json" ] \
  || [ -f "$INCOMING_DIR/shared/shared-dist/package.json.build" ]; } \
  || die "shared 产物结构异常"

log "== 4/4 切换 release 并重启服务 =="
bash "$DEPLOY_DIR/deploy/deploy-remote.sh"

RELEASE="$(head -n1 "$DEPLOY_DIR/RELEASE")"
[ "$RELEASE" = "$GIT_SHA" ] || die "RELEASE=$RELEASE 与提交 $GIT_SHA 不一致"

cleanup_staging
log "✅ 发布完成 RELEASE=$RELEASE current=$(readlink "$DEPLOY_DIR/current")"

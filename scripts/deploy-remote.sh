#!/usr/bin/env bash
# 生产环境原子发布脚本（由 .github/workflows/deploy.yml 的 deploy job 上传后执行）。
#
# 结构：
#   $DEPLOY_DIR/
#     ├── current -> releases/<ts>_<sha>     # 唯一切换点（符号链接，rename 原子替换）
#     ├── releases/<ts>_<sha>/{admin/admin-dist, manager/manager-dist, user/user-dist, api, shared}
#     ├── releases/.previous                 # 上一次成功发布的 release（自动回滚目标）
#     ├── incoming/                          # CI 上传的暂存区，永远不是线上目录
#     ├── data/uploads                       # 共享数据，不随发布切换
#     └── RELEASE                            # 当前 commit SHA（兼容旧工具）
#
# 用法：
#   bash deploy-remote.sh                     # 正常发布（incoming/ 已就绪）
#   bash deploy-remote.sh --list              # 列出 release
#   bash deploy-remote.sh --rollback [release] # 回滚到 .previous 或指定 release
#   bash deploy-remote.sh --drill static|pm2  # 回滚演练（克隆当前版本，注入失败）
#   bash deploy-remote.sh --drill migrate     # 迁移失败演练（只跑快照+迁移，不切换）
#
# 失败语义：任一步失败 → trap → current 回指 .previous → 重启旧 API → 探活 → 退出非 0。
# 数据库迁移不回滚；迁移前必有一份可恢复快照（backups/db/pre-migrate-*）。
# 健康检查分档：canary/切换后用 ready（DB 硬失败），回滚用 live（避免 DB 外部故障误判回滚失败）。
set -Eeo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/www/wwwroot/promo-hub}"
CERT_DIR="${CERT_DIR:-/etc/nginx/ssl}"
APP_NAME="promo-api"
CANARY_NAME="promo-api-canary"
CANARY_PORT="${CANARY_PORT:-3001}"
INCOMING_DIR="$DEPLOY_DIR/incoming"
RELEASES_DIR="$DEPLOY_DIR/releases"
CURRENT_LINK="$DEPLOY_DIR/current"
PREV_FILE="$RELEASES_DIR/.previous"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
HEALTH_TRIES="${HEALTH_TRIES:-15}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"
NGINX_CONF="/etc/nginx/conf.d/promo-hub.conf"
VERIFY_HOST="${VERIFY_HOST:-www.jlbtg.cn}"

CURRENT_STEP="init"
SWITCHED=0
TRAP_ACTIVE=0
REL_ABS=""
PREV_ABS=""
PREV_REL=""
CREATE_MODE="deploy"
# 最近一次探活解析出的健康结论：ok / degraded(...) / not-ready(...) / unparsed
HEALTH_STATE=""

log() { echo "[$(date +%H:%M:%S)] $*"; }
step() { CURRENT_STEP="$1"; echo ""; echo "===== $1 ====="; }

die() {
  echo "❌ $*" >&2
  if [ "$SWITCHED" = "1" ]; then
    on_error 1
  fi
  if [ -n "$REL_ABS" ] && [ -d "$REL_ABS" ] && [ "$CREATE_MODE" = "deploy" ] \
     && [ "$REL_ABS" != "$(current_abs)" ]; then
    rm -rf "$REL_ABS"
    echo "🧹 已清理半成品 release：$(rel_of "$REL_ABS")" >&2
  fi
  exit 1
}

# ---------------------------------------------------------------- 基础工具

find_pm2() {
  local p
  p="$(command -v pm2 || true)"
  if [ -z "$p" ]; then
    for c in /usr/local/bin/pm2 /usr/bin/pm2 /root/.nvm/versions/node/*/bin/pm2; do
      if [ -x "$c" ]; then p="$c"; break; fi
    done
  fi
  [ -n "$p" ] || die "找不到 pm2，无法管理 API 进程"
  printf '%s' "$p"
}

env_get() {
  local key="$1" file="$2"
  grep -E "^${key}=" "$file" 2>/dev/null | head -n 1 | cut -d= -f2- || true
}

api_port() {
  local p
  p="$(env_get PORT "$1")"
  echo "${p:-3000}"
}

rel_of() { # 绝对路径 -> 相对 DEPLOY_DIR（用于符号链接）
  local p="$1"
  case "$p" in
    "$DEPLOY_DIR"/*) printf '%s' "${p#"$DEPLOY_DIR"/}" ;;
    *) printf '%s' "$p" ;;
  esac
}

abs_of() {
  local p="$1"
  case "$p" in
    /*) printf '%s' "$p" ;;
    *) printf '%s/%s' "$DEPLOY_DIR" "$p" ;;
  esac
}

current_abs() { readlink -f "$CURRENT_LINK" 2>/dev/null || true; }

switch_current() { # $1 = 绝对或相对 release 路径
  local target
  target="$(rel_of "$1")"
  ln -sfn "$target" "$DEPLOY_DIR/.current.tmp"
  mv -Tf "$DEPLOY_DIR/.current.tmp" "$CURRENT_LINK"
  log "🔗 current -> $target"
}

wait_health() { # $1=port $2=tries $3=ready|live（默认 ready）
  local port="$1" tries="${2:-$HEALTH_TRIES}" mode="${3:-ready}" path i body state
  if [ "$mode" = "live" ]; then path="/api/health/live"; else path="/api/health"; fi
  for ((i = 1; i <= tries; i++)); do
    body="$(curl -sf -m 3 "http://127.0.0.1:${port}${path}" 2>/dev/null || true)"
    if [ -n "$body" ]; then
      state="$(health_state_of "$body")"
      HEALTH_STATE="$state"
      log "✅ ${mode} 探活通过（端口 ${port}，第 ${i} 次探测，health=${state:-unknown}）"
      if [ -n "$state" ] && [ "$state" != "ok" ] && [ "$state" != "unparsed" ]; then
        # 降级不阻断发布：Redis 计数降级/目录降级时服务仍可用，阻断会让「Redis 抖动期间发不出修复版本」；
        # 但降级项必须显式打到日志与发布结论里，不能再统一写 health=ok
        echo "⚠️  健康检查降级：${state}（可用性策略保持不变，未阻断发布）" >&2
      fi
      return 0
    fi
    sleep 1
  done
  echo "❌ ${mode} 探活 ${tries}s 未通过（端口 ${port}）" >&2
  return 1
}

# /api/health 响应 → ok / degraded(原因1; 原因2) / not-ready(原因) / unparsed
# 只读 data.degradedReasons（服务端已逐条列出降级项），不再仅凭 HTTP 200 判「一切正常」
health_state_of() { # $1=json
  printf '%s' "$1" | node -e '
let raw = ""
process.stdin.on("data", (chunk) => { raw += chunk })
process.stdin.on("end", () => {
  try {
    const body = JSON.parse(raw)
    const data = (body && body.data) || {}
    const reasons = Array.isArray(data.degradedReasons) ? data.degradedReasons : []
    if (data.ready === false) {
      process.stdout.write("not-ready(" + (body.message || "not ready") + ")")
      return
    }
    if (data.degraded === true) {
      process.stdout.write("degraded(" + (reasons.length ? reasons.join("; ") : "unspecified") + ")")
      return
    }
    process.stdout.write("ok")
  } catch {
    process.stdout.write("unparsed")
  }
})
'
}

# 当前线上健康结论（用于发布前后对比与最终结论展示）
health_now() { # $1=env 文件
  local body
  body="$(curl -sf -m 3 "http://127.0.0.1:$(api_port "$1")/api/health" 2>/dev/null || true)"
  if [ -z "$body" ]; then printf '%s' "unreachable"; else health_state_of "$body"; fi
}

# 持久目录守卫：必须是绝对路径、不在发布目录内、可创建且可写；不满足直接阻断发布。
# 缺变量在应用侧已 fail-fast，这里提前在「迁移/切换之前」拦住，避免发布成功但文件写进旧 release。
guard_persist_dir() { # $1=变量名 $2=目录
  local key="$1" dir="$2" probe
  [ -n "$dir" ] || die "$key 未配置：敏感文件必须落在发布目录之外的持久目录，发布已阻断"
  case "$dir" in
    /*) ;;
    *) die "$key 必须是绝对路径，当前：$dir" ;;
  esac
  case "$dir" in
    "$REL_ABS"|"$REL_ABS"/*|"$DEPLOY_DIR/api"|"$DEPLOY_DIR/api"/*)
      die "$key 指向发布目录（${dir}）：发布替换后会丢文件，发布已阻断" ;;
  esac
  mkdir -p "$dir" 2>/dev/null || die "$key 目录无法创建：$dir"
  [ -d "$dir" ] || die "$key 不是目录：$dir"
  probe="$dir/.deploy-write-probe.$$"
  if ! ( : > "$probe" ) 2>/dev/null; then
    die "$key 目录不可写：$dir"
  fi
  rm -f "$probe" 2>/dev/null || true
  log "✅ $key 目录校验通过：$dir"
}

pm2_start_api() { # $1=release 绝对路径（仅校验） $2=入口（可选，默认 index.js） $3=探针 ready|live（默认 ready）
  local rel="$1" entry="${2:-index.js}" probe="${3:-ready}" pm2
  pm2="$(find_pm2)"
  [ -d "$rel/api" ] || die "API 目录不存在：$rel/api"
  # 固定注册 current 符号链接：切换 release 后注册路径不变，才能用 pm2 reload 平滑重启；
  # 若沿用 release 绝对路径，reload 会重启旧代码，所以这里只把 current 作为执行路径。
  local stable_api="$DEPLOY_DIR/current/api"
  local script="$stable_api/$entry"
  [ -f "$script" ] || die "API 入口不存在：$script"

  # 仅在「已按稳定路径注册」时 reload，否则首次/旧注册（release 绝对路径）走 start 重建注册项
  local mode
  mode="$("$pm2" jlist 2>/dev/null | node -e '
let raw = ""
process.stdin.on("data", (chunk) => { raw += chunk })
process.stdin.on("end", () => {
  try {
    const app = JSON.parse(raw).find((item) => item.name === process.argv[1])
    const env = app && app.pm2_env
    const registered = !!(env && env.pm_cwd === process.argv[2] && env.pm_exec_path === process.argv[3])
    process.stdout.write(registered ? "reload" : "start")
  } catch {
    process.stdout.write("start")
  }
})
' "$APP_NAME" "$stable_api" "$script")"

  if [ "$mode" = "reload" ]; then
    log "♻️  pm2 reload（沿用稳定注册项，平滑重启）"
    if ! "$pm2" reload "$APP_NAME" --update-env >/dev/null 2>&1; then
      log "⚠️  pm2 reload 失败，回退为 start 重建进程"
      mode="start"
    fi
  fi
  if [ "$mode" != "reload" ]; then
    "$pm2" delete "$APP_NAME" >/dev/null 2>&1 || true
    "$pm2" start "$script" --name "$APP_NAME" --cwd "$stable_api" --time --max-memory-restart 600M >/dev/null
  fi

  if ! wait_health "$(api_port "$stable_api/.env")" "$HEALTH_TRIES" "$probe"; then
    echo "--- pm2 状态 ---" >&2
    "$pm2" list >&2 || true
    echo "--- 最近错误日志 ---" >&2
    tail -40 /root/.pm2/logs/${APP_NAME}-error.log 2>/dev/null >&2 || true
    return 1
  fi
  "$pm2" save >/dev/null 2>&1 || log "⚠️ pm2 save 失败（不影响本次运行，但重启机器后进程清单可能过期）"
  return 0
}

write_release() { # $1=sha $2=release（绝对或相对路径）
  local sha="$1" abs rel
  abs="$(abs_of "$2")"
  # 允许传 releases 下的目录名；不存在时按 $DEPLOY_DIR/<name> 解析会写错位置
  [ -d "$abs" ] || abs="$RELEASES_DIR/$2"
  rel="$(rel_of "$abs")"
  printf '%s\n' "$sha" > "$DEPLOY_DIR/RELEASE"
  printf '%s\n' "$rel" > "$RELEASES_DIR/.last"
  {
    printf 'sha=%s\n' "$sha"
    printf 'release=%s\n' "$rel"
    printf 'deployed_at=%s\n' "$(date -Is)"
  } > "$abs/RELEASE" 2>/dev/null || true
}

release_sha() { # $1=release 绝对路径；兼容旧的纯 sha 文件
  local f="$1/RELEASE"
  [ -f "$f" ] || { echo ""; return; }
  local s
  s="$(sed -n 's/^sha=//p' "$f" | head -n1)"
  [ -n "$s" ] || s="$(head -n1 "$f" | tr -d '[:space:]')"
  echo "$s"
}

verify_static() { # $1=release 绝对路径
  local rel="$1" fail=0 app code expect got asset
  log "🔍 静态验收（以 current 实际内容为准）"
  for app in user admin manager; do
    code=$(curl -sk -m 10 --resolve "$VERIFY_HOST:443:127.0.0.1" -o /tmp/verify.body -w '%{http_code}' "https://$VERIFY_HOST/$app/" || true)
    if [ "$code" != "200" ]; then
      echo "❌ /$app/ http=$code" >&2
      fail=1
      continue
    fi
    expect="$rel/$app/$app-dist/index.html"
    if [ ! -f "$expect" ]; then
      echo "❌ 验收基准文件缺失：$expect" >&2
      fail=1
      continue
    fi
    got=$(sha256sum /tmp/verify.body | cut -d' ' -f1)
    expect=$(sha256sum "$expect" | cut -d' ' -f1)
    if [ "$got" = "$expect" ]; then
      log "✅ /$app/ 200，body sha256 与 release 内 index.html 一致"
    else
      echo "❌ /$app/ 200 但内容不是本 release（hash 不一致）" >&2
      fail=1
    fi
  done

  for path in /favicon.ico /MP_verify_XGpX0TOr10ayUppj.txt /69584b3808d46aa560a28586227ad6c5.txt; do
    code=$(curl -sk -m 10 -o /dev/null -w '%{http_code}' --resolve "$VERIFY_HOST:443:127.0.0.1" "https://$VERIFY_HOST$path" || true)
    [ "$code" = "200" ] && log "✅ $path 200" || { echo "❌ $path http=$code" >&2; fail=1; }
  done

  if [ -f "$rel/user/user-dist/index.html" ]; then
    asset=$(grep -o '/user/assets/[^"]*\.js' "$rel/user/user-dist/index.html" | head -1 || true)
    if [ -n "$asset" ]; then
      code=$(curl -sk -m 10 -o /dev/null -w '%{http_code}' --resolve "$VERIFY_HOST:443:127.0.0.1" "https://$VERIFY_HOST$asset" || true)
      [ "$code" = "200" ] && log "✅ asset $asset 200" || { echo "❌ asset $asset http=$code" >&2; fail=1; }
    fi
  fi

  if [ -f "$rel/.drill_fail_static" ]; then
    echo "🧪 DRILL: 注入静态验收失败" >&2
    fail=1
  fi
  return "$fail"
}

# ---------------------------------------------------------------- 回滚

rollback_to() { # $1=目标 release 绝对路径；失败时不再递归回滚
  local target="$1"
  local env_source
  if [ ! -d "$target" ]; then
    echo "❌ 回滚目标不存在：$target" >&2
    return 1
  fi
  echo ""
  echo "=============================================="
  echo "🔙 回滚：$(basename "$(current_abs)") -> $(basename "$target")"
  echo "=============================================="
  # 回滚只回代码，不回退配置：先记住回滚前正在使用的 .env，切换后覆盖到目标 release，
  # 避免轮换过的 DB 密码/JWT/短信/拉新密钥被旧 release 里的历史值带走。
  env_source="$(current_abs)"
  switch_current "$target" || true
  if [ -n "$env_source" ] && [ -f "$env_source/api/.env" ] && [ "$env_source" != "$target" ]; then
    cp -a "$env_source/api/.env" "$target/api/.env"
    chmod 600 "$target/api/.env"
    log "🔐 已保留回滚前的 .env（配置与密钥不随代码回退）"
  fi
  # 回滚用 live：DB 外部故障时也要能把代码切回旧版本，不能把「DB 不可用」误报成「回滚失败」
  if ! pm2_start_api "$target" "index.js" "live"; then
    echo "❌ 回滚后 API 仍无法启动，请立即人工介入（release: $target）" >&2
    return 1
  fi
  write_release "$(release_sha "$target")" "$target"
  if ! verify_static "$target"; then
    echo "❌ 回滚后静态验收失败，请立即人工介入" >&2
    return 1
  fi
  echo "✅ 回滚完成：$(rel_of "$target")（数据库不回滚）"
}

on_error() {
  local rc="${1:-1}"
  [ "$TRAP_ACTIVE" = "1" ] && return
  TRAP_ACTIVE=1
  trap - ERR
  echo ""
  echo "❌ 部署失败：步骤「${CURRENT_STEP}」退出码 ${rc}" >&2
  if [ "$SWITCHED" = "1" ] && [ -n "$PREV_ABS" ]; then
    if rollback_to "$PREV_ABS"; then
      echo "✅ 已自动回滚到 $(basename "$PREV_ABS")，站点恢复可用" >&2
    else
      echo "🚨 自动回滚未能恢复，立即人工介入！当前 current=$(readlink "$CURRENT_LINK" 2>/dev/null)" >&2
    fi
  else
    echo "ℹ️ 尚未切换 current，线上未受影响" >&2
    if [ -n "$REL_ABS" ] && [ -d "$REL_ABS" ] && [ "$CREATE_MODE" = "deploy" ]; then
      rm -rf "$REL_ABS"
      echo "🧹 已清理半成品 release：$(rel_of "$REL_ABS")" >&2
    fi
  fi
  exit "$rc"
}

# ---------------------------------------------------------------- 模式

MODE="deploy"
DRILL=""
case "${1:-}" in
  --list|list) MODE="list" ;;
  --rollback) MODE="rollback"; TARGET_REL="${2:-}" ;;
  --drill) MODE="drill"; DRILL="${2:-}" ;;
  --help|-h)
    sed -n '2,22p' "$0"
    exit 0
    ;;
  "") ;;
  *) die "未知参数：$1（可用：--list / --rollback [release] / --drill static|pm2|migrate）" ;;
esac

trap 'on_error $?' ERR

command -v curl >/dev/null || die "缺少 curl"
mkdir -p "$DEPLOY_DIR" "$RELEASES_DIR" "$CERT_DIR" "$INCOMING_DIR"

# ---------------------------------------------------------------- list

if [ "$MODE" = "list" ]; then
  cur="$(current_abs)"
  prev="$(cat "$PREV_FILE" 2>/dev/null || true)"
  echo "release 列表（新 -> 旧）："
  for d in "$RELEASES_DIR"/*/; do
    [ -d "$d" ] || continue
    name="$(basename "$d")"
    mark=""
    [ "$(readlink -f "$d")" = "$cur" ] && mark="  <- current"
    [ "$(readlink -f "$d")" = "$prev" ] && mark="$mark [previous]"
    size=$(du -sh "$d" 2>/dev/null | cut -f1)
    printf '  %-40s %6s%s\n' "$name" "$size" "$mark"
  done
  exit 0
fi

# ---------------------------------------------------------------- 回滚模式

if [ "$MODE" = "rollback" ]; then
  CUR_ABS="$(current_abs)"
  [ -n "$CUR_ABS" ] || die "current 不存在，无法回滚"
  if [ -n "$TARGET_REL" ]; then
    TARGET_ABS="$(abs_of "$TARGET_REL")"
  else
    TARGET_ABS="$(cat "$PREV_FILE" 2>/dev/null || true)"
  fi
  [ -n "$TARGET_ABS" ] && [ -d "$TARGET_ABS" ] || die "回滚目标不存在（可用 --list 查看）"
  [ "$TARGET_ABS" != "$CUR_ABS" ] || die "回滚目标与当前版本相同"
  printf '%s\n' "$CUR_ABS" > "$PREV_FILE"
  rollback_to "$TARGET_ABS" || exit 1
  exit 0
fi

# ---------------------------------------------------------------- 目录基线

if [ ! -e "$CURRENT_LINK" ]; then
  # 兼容首次迁移：把现有 legacy 目录收进一个 bootstrap release
  if [ -d "$DEPLOY_DIR/admin" ] && [ -d "$DEPLOY_DIR/api" ]; then
    step "首次迁移：从现有目录创建 bootstrap release"
    BSHA=$(cat "$DEPLOY_DIR/RELEASE" 2>/dev/null | head -n1 | tr -d '[:space:]' || true)
    BSHA=${BSHA:-unknown}
    BREL="$RELEASES_DIR/$(date +%Y%m%d_%H%M%S)_bootstrap_$(echo "$BSHA" | cut -c1-7)"
    mkdir -p "$BREL"
    cp -a "$DEPLOY_DIR/admin" "$DEPLOY_DIR/manager" "$DEPLOY_DIR/user" "$DEPLOY_DIR/api" "$DEPLOY_DIR/shared" "$BREL"/
    printf '%s\n' "$BSHA" > "$BREL/RELEASE"
    switch_current "$BREL"
    log "✅ bootstrap release：$(rel_of "$BREL")"
  else
    die "current 与 legacy 目录都不存在，全新机器请先按 DEPLOY.md 初始化目录结构"
  fi
fi

CUR_ABS="$(current_abs)"
[ -n "$CUR_ABS" ] || die "current 无法解析：$CURRENT_LINK"

# ---------------------------------------------------------------- 迁移失败演练

if [ "$MODE" = "drill" ] && [ "$DRILL" = "migrate" ]; then
  DREL="$RELEASES_DIR/$(date +%Y%m%d_%H%M%S)_drill_migrate"
  DCNF="$(mktemp /tmp/.drillmigrate.XXXXXX)"
  trap 'rm -f "$DCNF" /tmp/drill-migrate.log; if [ -n "${DREL:-}" ]; then rm -rf "$DREL"; fi' EXIT
  chmod 600 "$DCNF"

  step "演练准备：克隆当前 release，注入必失败迁移"
  mkdir -p "$DREL"
  cp -a "$CUR_ABS/." "$DREL/"
  cat > "$DREL/api/migrations/9999_zz_drill_fail.ts" <<'TS'
export async function up(): Promise<void> {
  throw new Error('DRILL: 迁移失败演练（在任何 DDL 之前抛出）')
}

export async function down(): Promise<void> {}
TS

  ENVF="$DREL/api/.env"
  [ -f "$ENVF" ] || die "演练 release 缺少 .env"
  set -a
  # shellcheck disable=SC1090
  . "$ENVF"
  set +a
  printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword=%s\n' \
    "$DB_HOST" "$DB_PORT" "$DB_USER" "$DB_PASSWORD" > "$DCNF"
  BEFORE_MIG="$(mysql --defaults-extra-file="$DCNF" -N -e "SELECT COUNT(*) FROM \`$DB_NAME\`.knex_migrations")"
  DB_NAMES="$(mysql --defaults-extra-file="$DCNF" -N -e "SELECT name FROM \`$DB_NAME\`.knex_migrations")"
  PENDING="$(comm -23 <(ls -1 "$DREL/api/migrations" | sort) <(printf '%s\n' "$DB_NAMES" | sort) | tr '\n' ' ')"
  # 只允许演练迁移本身待执行；否则本次演练会顺手跑真实迁移，污染结果
  [ "$PENDING" = "9999_zz_drill_fail.ts " ] || die "演练中止：存在其他待执行迁移（${PENDING:-无}）"
  echo "BEFORE_RELEASE=$(cat "$DEPLOY_DIR/RELEASE" 2>/dev/null) current=$(readlink "$CURRENT_LINK") migrations=$BEFORE_MIG health=$(health_now "$ENVF")"

  step "演练：迁移前快照"
  SNAP_OUT="$(bash "$DEPLOY_DIR/deploy/db-backup.sh" pre-migrate "$ENVF" "drill-$(head -n1 "$DEPLOY_DIR/RELEASE" | cut -c1-7)")" || {
    echo "$SNAP_OUT" >&2
    die "演练失败：迁移前快照未生成"
  }
  echo "$SNAP_OUT"
  SNAP="$(printf '%s\n' "$SNAP_OUT" | sed -n 's/^.*SNAPSHOT_PATH=//p' | tail -1)"
  [ -n "$SNAP" ] && [ -s "$SNAP" ] || die "演练失败：拿不到快照路径"

  step "演练：执行必失败迁移"
  # 放在 if 条件里执行：ERR trap 不会把「预期内的失败」当成部署失败
  if (cd "$DREL/api" && ./node_modules/.bin/tsx node_modules/knex/bin/cli.js migrate:latest --env production) \
    > /tmp/drill-migrate.log 2>&1; then
    MIG_RC=0
  else
    MIG_RC=$?
  fi
  AFTER_MIG="$(mysql --defaults-extra-file="$DCNF" -N -e "SELECT COUNT(*) FROM \`$DB_NAME\`.knex_migrations")"
  echo "AFTER current=$(readlink "$CURRENT_LINK") RELEASE=$(cat "$DEPLOY_DIR/RELEASE" 2>/dev/null) migrations=$AFTER_MIG"
  tail -5 /tmp/drill-migrate.log | sed 's/^/  | /'

  [ "$MIG_RC" -ne 0 ] || die "演练失败：迁移本应失败却成功（检查注入）"
  [ "$AFTER_MIG" = "$BEFORE_MIG" ] || die "演练失败：knex_migrations 记录变化（$BEFORE_MIG -> $AFTER_MIG）"
  [ "$(readlink "$CURRENT_LINK")" = "$(rel_of "$CUR_ABS")" ] || die "演练失败：current 被切换"
  curl -sf -m 3 "http://127.0.0.1:$(api_port "$CUR_ABS/api/.env")/api/health/live" >/dev/null \
    || die "演练失败：站点存活探针不通过"

  echo "DRILL_PASS migrate rc=$MIG_RC migrations=$AFTER_MIG snapshot=$(basename "$SNAP") current=$(readlink "$CURRENT_LINK")"
  exit 0
fi

# ---------------------------------------------------------------- 演练模式

if [ "$MODE" = "drill" ]; then
  case "$DRILL" in
    static|pm2) ;;
    *) die "演练类型必须是 static 或 pm2" ;;
  esac
  step "演练准备：克隆当前 release（注入 ${DRILL} 失败）"
  PREV_ABS="$CUR_ABS"
  PREV_REL="$(rel_of "$CUR_ABS")"
  DREL="$RELEASES_DIR/$(date +%Y%m%d_%H%M%S)_drill_$(basename "$CUR_ABS" | awk -F_ '{print $NF}')"
  mkdir -p "$DREL"
  cp -a "$CUR_ABS/." "$DREL/"
  REL_ABS="$DREL"
  CREATE_MODE="drill"
  case "$DRILL" in
    static) touch "$DREL/.drill_fail_static" ;;
    pm2)
      touch "$DREL/.drill_fail_pm2"
      printf 'process.exit(1)\n' > "$DREL/api/__drill_fail__.js"
      ;;
  esac

  echo "BEFORE current=$(readlink "$CURRENT_LINK") RELEASE=$(cat "$DEPLOY_DIR/RELEASE" 2>/dev/null) health=$(health_now "$CUR_ABS/api/.env")"

  printf '%s\n' "$PREV_ABS" > "$PREV_FILE"
  SWITCHED=0
  switch_current "$DREL"
  SWITCHED=1
  echo "AFTER_SWITCH current=$(readlink "$CURRENT_LINK")"

  if [ "$DRILL" = "pm2" ]; then
    step "演练：新进程启动失败"
    pm2_start_api "$DREL" "__drill_fail__.js"
  else
    step "演练：先正常发布，再让静态验收失败"
    pm2_start_api "$DREL"
    verify_static "$DREL"
  fi
  # 正常情况不会走到这里（上面的命令必然失败触发 trap）
  echo "❌ 演练未按预期失败（检查未能注入故障）" >&2
  exit 1
fi

# ---------------------------------------------------------------- 正式发布

step "0. 预检"
[ -d "$INCOMING_DIR" ] || die "incoming 不存在：$INCOMING_DIR（请先上传产物）"
SHA="${GIT_SHA:-unknown}"
SHA_SHORT="$(echo "$SHA" | cut -c1-7)"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
[ "${NODE_MAJOR:-0}" -ge 22 ] || die "服务器 Node 版本不满足要求（当前 $(node -v 2>/dev/null || echo 未安装)，要求 >=22，与 CI 一致）"
REL_NAME="$(date +%Y%m%d_%H%M%S)_${SHA_SHORT}"
REL_ABS="$RELEASES_DIR/$REL_NAME"
[ ! -e "$REL_ABS" ] || die "release 已存在：$REL_NAME"

FREE_KB=$(df -Pk "$DEPLOY_DIR" | awk 'NR==2 {print $4}')
[ "${FREE_KB:-0}" -gt 2097152 ] || die "磁盘可用空间不足 2G（当前 ${FREE_KB}KB），拒绝发布"
log "磁盘可用：$((FREE_KB / 1024))MB"

mkdir -p "$REL_ABS"
chmod 755 "$RELEASES_DIR" "$REL_ABS"

step "1. 从 incoming 组装 release"
for app in admin manager user api shared; do
  [ -d "$INCOMING_DIR/$app" ] || die "incoming/$app 缺失"
  mkdir -p "$REL_ABS/$app"
  cp -a "$INCOMING_DIR/$app/." "$REL_ABS/$app/"
done
# scp 会保留一层 *-dist 目录：api / shared 需要展开到根
if [ -d "$REL_ABS/api/api-dist" ]; then
  cp -a "$REL_ABS/api/api-dist/." "$REL_ABS/api/"
  rm -rf "$REL_ABS/api/api-dist"
fi
if [ -d "$REL_ABS/shared/shared-dist" ]; then
  cp -a "$REL_ABS/shared/shared-dist/." "$REL_ABS/shared/"
  rm -rf "$REL_ABS/shared/shared-dist"
fi
if [ -f "$REL_ABS/shared/package.json.build" ]; then
  mv "$REL_ABS/shared/package.json.build" "$REL_ABS/shared/package.json"
fi
[ -f "$REL_ABS/admin/admin-dist/index.html" ] || die "admin 产物缺失（admin/admin-dist/index.html）"
[ -f "$REL_ABS/manager/manager-dist/index.html" ] || die "manager 产物缺失"
[ -f "$REL_ABS/user/user-dist/index.html" ] || die "user 产物缺失"
[ -f "$REL_ABS/api/index.js" ] || [ -f "$REL_ABS/api/dist/index.js" ] || die "API 入口缺失"
[ -f "$REL_ABS/shared/package.json" ] || die "shared/package.json 缺失"
chmod -R a+rX "$REL_ABS/admin" "$REL_ABS/manager" "$REL_ABS/user"
log "✅ 产物结构校验通过"

step "2. 继承并校验 .env"
SRC_ENV="$CUR_ABS/api/.env"
if [ ! -f "$SRC_ENV" ]; then
  SRC_ENV="$DEPLOY_DIR/api/.env"
fi
[ -f "$SRC_ENV" ] || die "找不到线上 .env（$CUR_ABS/api/.env），请先人工确认配置"
cp -a "$SRC_ENV" "$REL_ABS/api/.env"
chmod 600 "$REL_ABS/api/.env"
ENV_FILE="$REL_ABS/api/.env"

MISSING=""
for KEY in DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME PORT JWT_SECRET; do
  [ -n "$(env_get "$KEY" "$ENV_FILE")" ] || MISSING="$MISSING $KEY"
done
[ -z "$MISSING" ] || die ".env 缺少必填项：${MISSING}（本次发布已阻断）"
log "✅ .env 必填项齐全"

PERSIST_DATA_DIR="${DATA_DIR:-$DEPLOY_DIR/data}"
case "$PERSIST_DATA_DIR" in
  "$DEPLOY_DIR/api"|"$DEPLOY_DIR/api/"*) PERSIST_DATA_DIR="$DEPLOY_DIR/data" ;;
esac
CUR_DATA_DIR="$(env_get DATA_DIR "$ENV_FILE")"
if [ "$CUR_DATA_DIR" != "$PERSIST_DATA_DIR" ]; then
  if grep -qE '^DATA_DIR=' "$ENV_FILE"; then
    sed -i "s|^DATA_DIR=.*|DATA_DIR=$PERSIST_DATA_DIR|" "$ENV_FILE"
  else
    printf 'DATA_DIR=%s\n' "$PERSIST_DATA_DIR" >> "$ENV_FILE"
  fi
  grep -qxE "DATA_DIR=$PERSIST_DATA_DIR" "$ENV_FILE" || die "DATA_DIR 写入失败"
  log "✅ DATA_DIR 已收敛：${CUR_DATA_DIR:-<空>} -> $PERSIST_DATA_DIR"
fi

PERSIST_VOUCHER_DIR="${SETTLEMENT_VOUCHER_DIR:-/www/wwwroot/promo-settlement-data/vouchers}"
case "$PERSIST_VOUCHER_DIR" in
  "$DEPLOY_DIR"|"$DEPLOY_DIR"/*) PERSIST_VOUCHER_DIR="/www/wwwroot/promo-settlement-data/vouchers" ;;
esac
CUR_VOUCHER_DIR="$(env_get SETTLEMENT_VOUCHER_DIR "$ENV_FILE")"
if [ "$CUR_VOUCHER_DIR" != "$PERSIST_VOUCHER_DIR" ]; then
  if grep -qE '^SETTLEMENT_VOUCHER_DIR=' "$ENV_FILE"; then
    sed -i "s|^SETTLEMENT_VOUCHER_DIR=.*|SETTLEMENT_VOUCHER_DIR=$PERSIST_VOUCHER_DIR|" "$ENV_FILE"
  else
    printf 'SETTLEMENT_VOUCHER_DIR=%s\n' "$PERSIST_VOUCHER_DIR" >> "$ENV_FILE"
  fi
  grep -qxE "SETTLEMENT_VOUCHER_DIR=$PERSIST_VOUCHER_DIR" "$ENV_FILE" || die "SETTLEMENT_VOUCHER_DIR 写入失败"
fi
PERSIST_APPLICATION_DIR="${MANAGER_APPLICATION_DOC_DIR:-/www/wwwroot/promo-manager-application-data/docs}"
case "$PERSIST_APPLICATION_DIR" in
  "$DEPLOY_DIR"|"$DEPLOY_DIR"/*) PERSIST_APPLICATION_DIR="/www/wwwroot/promo-manager-application-data/docs" ;;
esac
CUR_APPLICATION_DIR="$(env_get MANAGER_APPLICATION_DOC_DIR "$ENV_FILE")"
if [ "$CUR_APPLICATION_DIR" != "$PERSIST_APPLICATION_DIR" ]; then
  if grep -qE '^MANAGER_APPLICATION_DOC_DIR=' "$ENV_FILE"; then
    sed -i "s|^MANAGER_APPLICATION_DOC_DIR=.*|MANAGER_APPLICATION_DOC_DIR=$PERSIST_APPLICATION_DIR|" "$ENV_FILE"
  else
    printf 'MANAGER_APPLICATION_DOC_DIR=%s\n' "$PERSIST_APPLICATION_DIR" >> "$ENV_FILE"
  fi
  grep -qxE "MANAGER_APPLICATION_DOC_DIR=$PERSIST_APPLICATION_DIR" "$ENV_FILE" || die "MANAGER_APPLICATION_DOC_DIR 写入失败"
fi
mkdir -p "$PERSIST_DATA_DIR/uploads/covers" "$PERSIST_DATA_DIR/uploads/qrcodes" "$PERSIST_VOUCHER_DIR" "$PERSIST_APPLICATION_DIR"

# 发布前逐目录校验（结算凭证 / 入驻证照 / 审单截图 / 数据目录）：
# 必须在迁移与切换之前拦住，避免「发布成功但敏感文件写进旧 release、下次发布即丢失」。
CUR_AUDIT_DIR="$(env_get COMMISSION_AUDIT_DIR "$ENV_FILE")"
guard_persist_dir DATA_DIR "$PERSIST_DATA_DIR"
guard_persist_dir SETTLEMENT_VOUCHER_DIR "$PERSIST_VOUCHER_DIR"
guard_persist_dir MANAGER_APPLICATION_DOC_DIR "$PERSIST_APPLICATION_DIR"
guard_persist_dir COMMISSION_AUDIT_DIR "$CUR_AUDIT_DIR"

# 清掉 CI 透传的 Secret，避免 dotenv 不覆盖时顶掉服务器 .env
unset DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME \
      JWT_SECRET SESSION_SECRET ADMIN_PHONE ADMIN_PASSWORD \
      ALIBABA_CLOUD_ACCESS_KEY_ID ALIBABA_CLOUD_ACCESS_KEY_SECRET \
      ALIBABA_CLOUD_SMS_SIGN_NAME ALIBABA_CLOUD_SMS_TEMPLATE_CODE \
      ALIYUN_OCR_ACCESS_KEY_ID ALIYUN_OCR_ACCESS_KEY_SECRET ALIYUN_OCR_ENDPOINT \
      REDIS_HOST REDIS_PORT REDIS_PASSWORD REDIS_DB DATA_DIR SETTLEMENT_VOUCHER_DIR \
      MANAGER_APPLICATION_DOC_DIR 2>/dev/null || true

step "3. 安装生产依赖"
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
if [ -d "/root/.nvm" ] && [ -f "/root/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  source /root/.nvm/nvm.sh >/dev/null 2>&1 || true
fi
cd "$REL_ABS/api"
# 2.6：只接受 CI 生成的 package-lock.json，禁止降级 npm install 导致线上依赖树漂移。
if [ ! -f "package-lock.json" ]; then
  die "缺少 package-lock.json：拒绝不可复现的 npm install，请重新发布"
fi
npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund --registry="$NPM_REGISTRY" \
  || die "npm ci 失败（lock 与 package.json 不一致或依赖不可用）；拒绝降级安装"

log "🔍 sharp 自检..."
if ! node -e "import('sharp').then(()=>process.exit(0)).catch(()=>process.exit(1))"; then
  log "⚠️ sharp 无法加载，补装 linux-x64 二进制"
  npm install --no-save --os=linux --cpu=x64 sharp >/dev/null 2>&1 || true
  node -e "import('sharp').then(()=>{}).catch((e)=>{console.error(e.message);process.exit(1)})" || die "sharp 仍无法加载"
fi

mkdir -p node_modules/@promo
ln -sfn "$REL_ABS/shared" "node_modules/@promo/shared"
node -e "
  Promise.all([import('@promo/shared'), import('reflect-metadata'), import('tsyringe'), import('sharp'), import('mysql2')])
    .then(()=>console.log('✅ 关键依赖自检通过'))
    .catch((e)=>{console.error('❌ 依赖自检失败:', e.message);process.exit(1)})
" || die "关键依赖自检失败"

ASSERT_ROOT="$REL_ABS/api" node -e '
  const fs = require("fs"), path = require("path");
  const root = process.env.ASSERT_ROOT;
  const floors = { "qs": "6.16.1", "ip-address": "10.7.4", "sanitize-html": "2.18.0" };
  const cmp = (a,b) => { for (let i=0;i<3;i++){ const x=a[i]||0,y=b[i]||0; if(x!==y) return x-y; } return 0; };
  const bad = [];
  for (const [name, floor] of Object.entries(floors)) {
    const p = path.join(root, "node_modules", name, "package.json");
    if (!fs.existsSync(p)) { bad.push(name + ": 未安装"); continue; }
    const v = JSON.parse(fs.readFileSync(p,"utf8")).version || "0.0.0";
    const a = v.replace(/^[^0-9]*/,"").split("-")[0].split(".").map(Number);
    if (cmp(a, floor.split(".").map(Number)) < 0) bad.push(name + ": " + v + " < " + floor);
  }
  if (bad.length) { console.error("❌ 版本断言失败: " + bad.join("; ")); process.exit(1); }
  console.log("✅ 依赖版本断言通过");
' || die "依赖版本断言失败"

step "4. 迁移前数据库快照（失败即阻断）"
DB_BACKUP="$DEPLOY_DIR/deploy/db-backup.sh"
[ -f "$DB_BACKUP" ] || die "缺少 db-backup.sh（应与部署脚本一起上传）"
SNAP_OUT="$(bash "$DB_BACKUP" pre-migrate "$REL_ABS/api/.env" "$SHA" 2>&1)" || {
  echo "$SNAP_OUT" >&2
  die "迁移前数据库快照失败，本次发布已阻断（线上未切换）"
}
echo "$SNAP_OUT"
SNAP_FILE="$(printf '%s\n' "$SNAP_OUT" | sed -n 's/^.*SNAPSHOT_PATH=//p' | tail -1)"
[ -n "$SNAP_FILE" ] && [ -s "$SNAP_FILE" ] || die "迁移前快照路径异常（未拿到可恢复文件）"
log "✅ 迁移前快照：$(basename "$SNAP_FILE")"

step "4.1 迁移前快照恢复演练（轻量，失败即阻断）"
# 只证明「能备份」不够，必须在切换前证明「刚生成的备份能恢复」：
# 恢复到隔离临时库，核验表结构 / 表数 / knex_migrations 版本 / 关键资金表行数后即 drop，
# 生产库只做 SELECT 读数对比。完整版（含抽样流水）由每日 cron 的 --verify latest --deep 承担。
if [ "${DB_VERIFY_ON_DEPLOY:-1}" = "1" ]; then
  VERIFY_OUT="$(DB_ENV_FILE="$REL_ABS/api/.env" bash "$DB_BACKUP" --verify "$SNAP_FILE" --light 2>&1)" || {
    echo "$VERIFY_OUT" >&2
    die "迁移前快照恢复演练失败，本次发布已阻断（线上未切换；快照：$SNAP_FILE）"
  }
  echo "$VERIFY_OUT"
  log "✅ 快照已通过恢复演练（轻量：表结构 + 表数 + 迁移版本 + 关键资金表行数）"
else
  log "⚠️ 已跳过发布期恢复演练（DB_VERIFY_ON_DEPLOY=0）；每日定时任务仍会做完整演练"
fi

step "5. 数据库迁移（只允许 migrate:latest，禁止 migrate:down）"
# 2.5：资金类迁移的 down 会直接销毁流水/余额/提现记录，生产环境只能向前迁移；
# 回退一律走「停服 + 从 pre-migrate 快照恢复」，不允许在线上执行 migrate:down。
if [ "${MIGRATE_DOWN:-0}" = "1" ] || [ -n "${KNEX_MIGRATE_DOWN:-}" ]; then
  die "生产环境禁止 migrate:down：资金类迁移只能从当日备份恢复"
fi
# 当日备份前置校验：迁移前快照必须是今天生成的，否则阻断
SNAP_DAY="$(date -r "$SNAP_FILE" +%Y%m%d 2>/dev/null || true)"
[ "$SNAP_DAY" = "$(date +%Y%m%d)" ] || die "迁移前快照不是当日备份（$SNAP_FILE），已阻断迁移"
if [ -f "knexfile.ts" ] && [ -d "migrations" ]; then
  ./node_modules/.bin/tsx node_modules/knex/bin/cli.js migrate:list --env production || true
  # 迁移命令硬编码为 migrate:latest；任何 down/rollback 指令在上方已被拒绝
  ./node_modules/.bin/tsx node_modules/knex/bin/cli.js migrate:latest --env production \
    || die "数据库迁移失败（发布已阻断，线上未切换；恢复快照：$SNAP_FILE）"
  log "✅ 迁移完成（注意：数据库迁移不可回滚）"
else
  die "knexfile.ts 或 migrations 缺失"
fi

step "6. canary 探活（ready：DB 必须可用，不影响线上进程）"
PM2="$(find_pm2)"
"$PM2" delete "$CANARY_NAME" >/dev/null 2>&1 || true
# canary 只做健康探测：独立端口与进程名，不与线上实例互相影响
PORT="$CANARY_PORT" "$PM2" start "$REL_ABS/api/index.js" --name "$CANARY_NAME" --cwd "$REL_ABS/api" >/dev/null
if ! wait_health "$CANARY_PORT" 20; then
  echo "--- canary 错误日志 ---" >&2
  tail -30 /root/.pm2/logs/${CANARY_NAME}-error.log 2>/dev/null >&2 || true
  "$PM2" delete "$CANARY_NAME" >/dev/null 2>&1 || true
  die "canary 探活失败，新版本未上线（线上未受影响）"
fi
"$PM2" delete "$CANARY_NAME" >/dev/null 2>&1 || true

step "7. 原子切换 current"
PREV_ABS="$CUR_ABS"
PREV_REL="$(rel_of "$CUR_ABS")"
printf '%s\n' "$PREV_ABS" > "$PREV_FILE"
SWITCHED=1
switch_current "$REL_ABS"

step "8. 切换 API 进程"
if [ -f "$REL_ABS/api/__drill_fail__.js" ]; then
  pm2_start_api "$REL_ABS" "__drill_fail__.js"
else
  pm2_start_api "$REL_ABS"
fi

step "9. 静态验收"
verify_static "$REL_ABS" || die "静态验收失败（当前 current 已是新版本，将自动回滚）"

step "10. 收尾"
# 切换并重启后再取一次健康结论：最终展示的是「线上此刻」的状态，而不是 canary 阶段的
HEALTH_STATE="$(health_now "$REL_ABS/api/.env")"
write_release "$SHA" "$REL_NAME"
log "📌 RELEASE=$SHA release=$REL_NAME"

KEEP="$KEEP_RELEASES"
CUR_NOW="$(current_abs)"
PREV_NOW="$(cat "$PREV_FILE" 2>/dev/null || true)"
i=0
for d in $(ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null); do
  i=$((i + 1))
  [ "$i" -le "$KEEP" ] && continue
  abs="$(readlink -f "$d")"
  [ "$abs" = "$CUR_NOW" ] && continue
  [ "$abs" = "$PREV_NOW" ] && continue
  case "$(basename "$d")" in
    *_bootstrap_*|*_drill_*) continue ;;
  esac
  rm -rf "$d"
  log "🧹 清理旧 release：$(basename "$d")"
done

rm -rf "$INCOMING_DIR"/* 2>/dev/null || true

echo ""
echo "=============================================="
echo " 🎉 发布完成"
echo "   release : $REL_NAME"
echo "   sha     : $SHA"
echo "   previous: $PREV_REL"
echo "   health  : ${HEALTH_STATE:-unknown}"
echo "   api     : $(pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const p=JSON.parse(s).find(x=>x.name==="promo-api");console.log(p?p.pm2_env.status+" pid="+p.pid:"unknown")}catch(e){console.log("unknown")}})')"
echo "=============================================="
if [ -n "$HEALTH_STATE" ] && [ "$HEALTH_STATE" != "ok" ] && [ "$HEALTH_STATE" != "unparsed" ]; then
  echo "⚠️  本次发布后服务处于降级状态：$HEALTH_STATE"
  echo "   （不影响发布结果判定；Redis 计数/目录降级请按降级项排查）"
fi

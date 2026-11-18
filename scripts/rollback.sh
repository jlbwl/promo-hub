#!/usr/bin/env bash
# 回滚入口（瘦包装）。
#
# 真实逻辑只在 deploy-remote.sh 里维护（--rollback / --list），这里不重复实现，
# 避免两套代码在“切 symlink、重启 pm2、验收”这些关键动作上漂移。
#
# 用法：
#   rollback.sh                 # 回滚到 .previous
#   rollback.sh list            # 列出可用 release
#   rollback.sh <release目录名>  # 回滚到指定 release
#
# ⚠️ 只回滚代码与静态产物，数据库迁移不回滚（与部署脚本一致）。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="${DEPLOY_DIR:-/www/wwwroot/promo-hub}"

CANDIDATES=(
  "$DEPLOY_DIR/deploy/deploy-remote.sh"
  "$SCRIPT_DIR/deploy-remote.sh"
)
REMOTE=""
for c in "${CANDIDATES[@]}"; do
  if [ -f "$c" ]; then REMOTE="$c"; break; fi
done

if [ -z "$REMOTE" ]; then
  echo "❌ 找不到 deploy-remote.sh（已查找：${CANDIDATES[*]}）" >&2
  exit 1
fi

if [ "${1:-}" = "list" ]; then
  exec bash "$REMOTE" --list
fi

echo "⚠️ 数据库迁移不回滚，回滚只影响代码与静态产物。"
exec bash "$REMOTE" --rollback "${1:-}"

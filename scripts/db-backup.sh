#!/usr/bin/env bash
# 数据库备份 / 校验（由部署脚本与 cron 共用）。
#
# 用法：
#   db-backup.sh pre-migrate [env_file] [sha]   # 发布流程在 migrate:latest 之前调用
#   db-backup.sh daily                          # 每日定时任务调用
#   db-backup.sh --list                         # 列出快照
#   db-backup.sh --verify <file.sql.gz>         # 恢复到临时库校验后自动 drop
#
# 设计要点：
#   - 凭据写入临时 600 的 defaults-extra-file，密码不进 argv / 日志；
#   - 先写 .tmp，gzip -t 与建表数校验通过后才原子 mv；
#   - pre-migrate 保留 10 份，daily 保留 14 份；
#   - 只做「恢复到临时库」的只读校验，生产库恢复只写文档、不自动化。
set -Eeuo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/www/wwwroot/promo-hub}"
BACKUP_DIR="$DEPLOY_DIR/backups/db"
KEEP_PRE_MIGRATE="${KEEP_PRE_MIGRATE:-10}"
KEEP_DAILY="${KEEP_DAILY:-14}"
MYDUMP_TIMEOUT="${MYDUMP_TIMEOUT:-300}"

MODE="${1:-}"
ARG2="${2:-}"
ARG3="${3:-}"

CNF=""
TMPDB=""
TMP_DUMP=""

log() { echo "[$(date '+%F %T')] $*"; }
die() { echo "❌ $*" >&2; exit 1; }

cleanup() {
  # 演练库必须清干净：即使中途失败也尝试 drop（先 drop 再删凭据文件）
  if [ -n "$TMPDB" ] && [ -n "$CNF" ] && [ -f "$CNF" ]; then
    mysql --defaults-extra-file="$CNF" -e "DROP DATABASE IF EXISTS \`$TMPDB\`" >/dev/null 2>&1 || true
  fi
  if [ -n "$CNF" ]; then rm -f "$CNF"; fi
  if [ -n "$TMP_DUMP" ]; then rm -f "$TMP_DUMP"; fi
}
trap cleanup EXIT

command -v mysqldump >/dev/null 2>&1 || die "缺少 mysqldump"
command -v mysql >/dev/null 2>&1 || die "缺少 mysql 客户端"
command -v gzip >/dev/null 2>&1 || die "缺少 gzip"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

resolve_env() {
  local f="${1:-}"
  if [ -z "$f" ]; then
    f="$DEPLOY_DIR/current/api/.env"
    [ -f "$f" ] || f="$DEPLOY_DIR/api/.env"
  fi
  [ -f "$f" ] || die "找不到 .env（$f）"
  printf '%s' "$f"
}

load_credentials() {
  local env_file="$1"
  # shellcheck disable=SC1090
  set -a
  . "$env_file"
  set +a
  for key in DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME; do
    [ -n "${!key:-}" ] || die ".env 缺少 $key"
  done
  CNF="$(mktemp /tmp/.dbbackup.XXXXXX)"
  chmod 600 "$CNF"
  {
    echo "[client]"
    echo "host=$DB_HOST"
    echo "port=$DB_PORT"
    echo "user=$DB_USER"
    echo "password=$DB_PASSWORD"
  } > "$CNF"
}

prod_table_count() {
  mysql --defaults-extra-file="$CNF" -N -e \
    "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$DB_NAME' AND table_type='BASE TABLE'"
}

dump_to() {
  local target="$1"
  TMP_DUMP="$target.tmp"
  mysqldump --defaults-extra-file="$CNF" \
    --single-transaction --quick --routines --triggers --events \
    --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 \
    --max-allowed-packet=256M "$DB_NAME" \
    | gzip -c > "$TMP_DUMP" || { rm -f "$TMP_DUMP"; TMP_DUMP=""; echo "❌ mysqldump 执行失败" >&2; return 1; }

  [ -s "$TMP_DUMP" ] || { rm -f "$TMP_DUMP"; TMP_DUMP=""; echo "❌ 导出文件为空" >&2; return 1; }
  gzip -t "$TMP_DUMP" || { rm -f "$TMP_DUMP"; TMP_DUMP=""; echo "❌ gzip 完整性校验失败" >&2; return 1; }

  local got expected
  got="$(zcat "$TMP_DUMP" | grep -c '^CREATE TABLE' || true)"
  expected="$(prod_table_count)"
  if [ "$got" -lt "$expected" ]; then
    rm -f "$TMP_DUMP"; TMP_DUMP=""
    echo "❌ 建表数不符（dump=$got 期望>=$expected）" >&2
    return 1
  fi
  # 注意：不能直接 `zcat | head | grep -q`，pipefail 下 head 提前退出会让 zcat 收到 SIGPIPE
  local head_text
  head_text="$(zcat "$TMP_DUMP" 2>/dev/null | head -20 || true)"
  case "$head_text" in
    *"MySQL dump"*) ;;
    *)
      rm -f "$TMP_DUMP"; TMP_DUMP=""
      echo "❌ dump 头部异常" >&2
      return 1
      ;;
  esac

  mv -f "$TMP_DUMP" "$target"
  TMP_DUMP=""
  log "✅ 备份完成：$target（$(du -h "$target" | cut -f1)，表 $got/$expected）"
  log "SNAPSHOT_PATH=$target"
}

prune() {
  local pattern="$1" keep="$2"
  # shellcheck disable=SC2012
  ls -1t "$BACKUP_DIR"/$pattern 2>/dev/null | tail -n +$((keep + 1)) | while read -r f; do
    rm -f "$f"
    log "🧹 清理过期备份：$(basename "$f")"
  done
}

record_ok() {
  local file="$1" mode="$2"
  printf '%s mode=%s file=%s size=%s\n' "$(date -Is)" "$mode" "$(basename "$file")" "$(stat -c %s "$file" 2>/dev/null || echo '?')" \
    > "$BACKUP_DIR/.last_ok"
}

record_error() {
  printf '%s %s\n' "$(date -Is)" "$*" > "$BACKUP_DIR/.last_error"
}

case "$MODE" in
  pre-migrate|daily) ;;
  --list|list)
    echo "数据库快照（$BACKUP_DIR）："
    # shellcheck disable=SC2012
    ls -1sht "$BACKUP_DIR"/*.sql.gz 2>/dev/null || echo "  （暂无）"
    [ -f "$BACKUP_DIR/.last_ok" ] && { echo ""; echo "最近成功：$(cat "$BACKUP_DIR/.last_ok")"; }
    [ -f "$BACKUP_DIR/.last_error" ] && { echo "最近失败：$(cat "$BACKUP_DIR/.last_error")"; }
    exit 0
    ;;
  --verify|verify)
    [ -n "$ARG2" ] || die "用法：db-backup.sh --verify <file.sql.gz>"
    ;;
  *)
    sed -n '2,14p' "$0"
    exit 1
    ;;
esac

if [ "$MODE" = "pre-migrate" ]; then
  ENV_FILE="$(resolve_env "$ARG2")"
else
  ENV_FILE="$(resolve_env "")"
fi
load_credentials "$ENV_FILE"
log "已加载凭据：$ENV_FILE（host=$DB_HOST db=$DB_NAME）"

if [ "$MODE" = "pre-migrate" ]; then
  SHA="${ARG3:-unknown}"
  [ "$SHA" = "unknown" ] && { SHA="$(cat "$DEPLOY_DIR/RELEASE" 2>/dev/null | head -n1 | tr -d '[:space:]' || true)"; }
  SHA="${SHA:-unknown}"
  FILE="$BACKUP_DIR/pre-migrate-$(date +%Y%m%d_%H%M%S)_$(printf '%s' "$SHA" | cut -c1-7).sql.gz"
  if dump_to "$FILE"; then
    record_ok "$FILE" pre-migrate
    prune 'pre-migrate-*.sql.gz' "$KEEP_PRE_MIGRATE"
  else
    record_error "pre-migrate 备份失败"
    exit 1
  fi
  exit 0
fi

if [ "$MODE" = "daily" ]; then
  FILE="$BACKUP_DIR/daily-$(date +%Y%m%d).sql.gz"
  if dump_to "$FILE"; then
    record_ok "$FILE" daily
    prune 'daily-*.sql.gz' "$KEEP_DAILY"
  else
    record_error "daily 备份失败"
    exit 1
  fi
  exit 0
fi

# ---------------- --verify：恢复到临时库，读回数据后 drop ----------------
SRC="$ARG2"
[ -f "$SRC" ] || die "快照不存在：$SRC"
gzip -t "$SRC" || die "快照 gzip 校验失败：$SRC"

TMPDB="${RESTORE_DB_PREFIX:-promo_hub_restore_check_$(date +%Y%m%d_%H%M%S)}"
[ "$TMPDB" != "$DB_NAME" ] || die "临时库名不能与生产库相同"

log "🧪 恢复演练：$SRC -> $TMPDB"
mysql --defaults-extra-file="$CNF" -e \
  "CREATE DATABASE \`$TMPDB\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" \
  || die "创建临时库失败"

zcat "$SRC" | mysql --defaults-extra-file="$CNF" "$TMPDB" || die "导入临时库失败"

diff_tables="$(diff <(zcat "$SRC" | grep -oE '^CREATE TABLE `[^`]+`' | sed 's/^CREATE TABLE `//; s/`$//' | sort) \
  <(mysql --defaults-extra-file="$CNF" -N -e "SELECT table_name FROM information_schema.tables WHERE table_schema='$TMPDB' AND table_type='BASE TABLE'" | sort) || true)"
[ -z "$diff_tables" ] || die "表结构不一致：$diff_tables"

prod_n="$(prod_table_count)"
tmp_n="$(mysql --defaults-extra-file="$CNF" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$TMPDB' AND table_type='BASE TABLE'")"
[ "$tmp_n" = "$prod_n" ] || die "表数量不一致（临时=$tmp_n 生产=$prod_n）"

for t in orders customers products settlement_batches; do
  tmp_c="$(mysql --defaults-extra-file="$CNF" -N -e "SELECT COUNT(*) FROM \`$TMPDB\`.\`$t\`")"
  prod_c="$(mysql --defaults-extra-file="$CNF" -N -e "SELECT COUNT(*) FROM \`$DB_NAME\`.\`$t\`")"
  log "  $t：临时=$tmp_c 生产=$prod_c"
  [ "$tmp_c" -gt 0 ] || die "表 $t 在恢复库中为空"
done

# 真实读回校验：抽样读取一行，确认不是只有空表结构
sample="$(mysql --defaults-extra-file="$CNF" -N -e "SELECT COUNT(*) FROM (SELECT 1 FROM \`$TMPDB\`.\`orders\` LIMIT 1) t")"
[ "$sample" = "1" ] || die "恢复库 orders 无法读取数据"

log "✅ 恢复演练通过：$TMPDB 可读，表 ${tmp_n}/${prod_n} 一致，核心表均有数据"
mysql --defaults-extra-file="$CNF" -e "DROP DATABASE IF EXISTS \`$TMPDB\`" || die "演练库删除失败，请手工 drop：$TMPDB"
TMPDB=""
log "🧹 演练库已删除"

#!/usr/bin/env bash
# 数据库备份 / 校验（由部署脚本与 cron 共用）。
#
# 用法：
#   db-backup.sh pre-migrate [env_file] [sha]   # 发布流程在 migrate:latest 之前调用
#   db-backup.sh daily                          # 每日定时任务调用
#   db-backup.sh --list                         # 列出快照与最近演练结论
#   db-backup.sh --verify latest                # 恢复演练最新一份快照
#   db-backup.sh --verify 3                     # 恢复演练最近 3 份（按时间倒序）
#   db-backup.sh --verify last 3                # 同上
#   db-backup.sh --verify <file.sql.gz>         # 恢复演练指定快照
#   （--verify 追加 --light 只做表结构/迁移/资金表行数；默认 --deep 另加抽样流水）
#
# 设计要点：
#   - 凭据写入临时 600 的 defaults-extra-file，密码不进 argv / 日志；
#   - 先写 .tmp，gzip -t 与建表数校验通过后才原子 mv；
#   - pre-migrate 保留 10 份，daily 保留 14 份；
#   - 恢复演练一律使用隔离临时库，结束（含失败）即 drop，绝不碰生产库数据；
#     生产库只做 SELECT 读数对比；
#   - 演练结论写入 backups/db/.last_verify 与 .last_verify_error。
set -Eeuo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/www/wwwroot/promo-hub}"
BACKUP_DIR="$DEPLOY_DIR/backups/db"
KEEP_PRE_MIGRATE="${KEEP_PRE_MIGRATE:-10}"
KEEP_DAILY="${KEEP_DAILY:-14}"
MYDUMP_TIMEOUT="${MYDUMP_TIMEOUT:-300}"
# 恢复演练：深度（light=部署期轻量，deep=定时完整）、抽样条数、关键资金表清单
VERIFY_DEPTH="${VERIFY_DEPTH:-deep}"
VERIFY_SAMPLE_ROWS="${VERIFY_SAMPLE_ROWS:-5}"
VERIFY_MONEY_TABLES="${VERIFY_MONEY_TABLES:-user_wallet wallet_record withdraw_apply settlement_batches settlement_items commission_settlements platform_receipts}"

MODE="${1:-}"
if [ "$MODE" = "--verify" ]; then MODE="verify"; fi
shift || true

CNF=""
TMPDB=""
TMP_DUMP=""
CUR_SNAP=""
VERIFY_LIST=""
VERIFY_SUMMARY=""
VERIFY_NEWEST=""
VERIFY_STRICT_EMPTY=""

log() { echo "[$(date '+%F %T')] $*"; }
die() {
  echo "❌ $*" >&2
  if { [ "$MODE" = "verify" ] || [ "$MODE" = "pre-migrate" ] || [ "$MODE" = "daily" ]; } && [ -d "$BACKUP_DIR" ]; then
    printf '%s mode=%s depth=%s snapshot=%s result=FAIL reason=%s\n' \
      "$(date -Is)" "$MODE" "$VERIFY_DEPTH" "${CUR_SNAP:-?}" "$*" > "$BACKUP_DIR/.last_verify_error" 2>/dev/null || true
  fi
  exit 1
}

cleanup() {
  # 演练库必须清干净：即使中途失败也尝试 drop（先 drop 再删凭据文件）
  if [ -n "$TMPDB" ] && [ -n "$CNF" ] && [ -f "$CNF" ]; then
    mysql --defaults-extra-file="$CNF" -e "DROP DATABASE IF EXISTS \`$TMPDB\`" >/dev/null 2>&1 || true
  fi
  if [ -n "$CNF" ]; then rm -f "$CNF"; fi
  if [ -n "$TMP_DUMP" ]; then rm -f "$TMP_DUMP"; fi
}
trap cleanup EXIT

usage() { sed -n '2,20p' "$0"; }

# ---------------------------------------------------------------- 参数解析
ENV_ARG=""
SHA_ARG=""
VERIFY_TARGET="latest"   # latest | recent | file
VERIFY_RECENT=1
VERIFY_FILE=""

parse_verify_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --light) VERIFY_DEPTH=light ;;
      --deep) VERIFY_DEPTH=deep ;;
      latest) VERIFY_TARGET="latest" ;;
      last)
        VERIFY_TARGET="recent"
        if [ $# -ge 2 ] && printf '%s' "$2" | grep -qE '^[0-9]+$'; then
          VERIFY_RECENT="$2"; shift
        fi
        ;;
      ''|*[!0-9]*) VERIFY_TARGET="file"; VERIFY_FILE="$1" ;;
      *) VERIFY_TARGET="recent"; VERIFY_RECENT="$1" ;;
    esac
    shift
  done
  case "$VERIFY_DEPTH" in
    light|deep) ;;
    *) die "未知演练深度：$VERIFY_DEPTH（只支持 light / deep）" ;;
  esac
}

case "$MODE" in
  pre-migrate)
    ENV_ARG="${1:-}"
    SHA_ARG="${2:-}"
    ;;
  daily) ;;
  --list|list) ;;
  verify)
    parse_verify_args "$@"
    ;;
  *)
    usage
    exit 1
    ;;
esac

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

# ---------------------------------------------------------------- 读数工具（全部只读）
sql_n() { mysql --defaults-extra-file="$CNF" -N -B -e "$1"; }

db_table_count() {
  sql_n "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$1' AND table_type='BASE TABLE'"
}

db_table_names() {
  # 统一用 LC_ALL=C 排序：MySQL 的 ORDER BY 受 utf8mb4 排序规则影响（下划线不参与比较），
  # 与 shell 侧 sort 的顺序不一致会让 diff/comm 把同名表误判成「结构不一致」。
  sql_n "SELECT table_name FROM information_schema.tables WHERE table_schema='$1' AND table_type='BASE TABLE'" | LC_ALL=C sort -u
}

has_table() {
  [ "$(sql_n "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$1' AND table_name='$2' AND table_type='BASE TABLE'")" = "1" ]
}

row_count() {
  sql_n "SELECT COUNT(*) FROM \`$1\`.\`$2\`"
}

sql_s() {
  mysql --defaults-extra-file="$CNF" -N -B -e "$1" | head -n 1
}

# ---------------------------------------------------------------- 备份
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

# ---------------------------------------------------------------- --list
if [ "$MODE" = "--list" ] || [ "$MODE" = "list" ]; then
  echo "数据库快照（$BACKUP_DIR）："
  # shellcheck disable=SC2012
  ls -1sht "$BACKUP_DIR"/*.sql.gz 2>/dev/null || echo "  （暂无）"
  [ -f "$BACKUP_DIR/.last_ok" ] && { echo ""; echo "最近成功：$(cat "$BACKUP_DIR/.last_ok")"; }
  [ -f "$BACKUP_DIR/.last_error" ] && { echo "最近失败：$(cat "$BACKUP_DIR/.last_error")"; }
  [ -f "$BACKUP_DIR/.last_verify" ] && { echo ""; echo "最近演练：$(cat "$BACKUP_DIR/.last_verify")"; }
  [ -f "$BACKUP_DIR/.last_verify_error" ] && { echo "最近演练失败：$(cat "$BACKUP_DIR/.last_verify_error")"; }
  exit 0
fi

if [ "$MODE" = "pre-migrate" ]; then
  ENV_FILE="$(resolve_env "$ENV_ARG")"
else
  ENV_FILE="$(resolve_env "${DB_ENV_FILE:-}")"
fi
load_credentials "$ENV_FILE"
log "已加载凭据：$ENV_FILE（host=$DB_HOST db=$DB_NAME）"

if [ "$MODE" = "pre-migrate" ]; then
  SHA="${SHA_ARG:-unknown}"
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

# ---------------------------------------------------------------- verify：选快照
resolve_verify_list() {
  VERIFY_NEWEST="$(ls -1t "$BACKUP_DIR"/*.sql.gz 2>/dev/null | head -n 1 || true)"
  case "$VERIFY_TARGET" in
    latest) VERIFY_LIST="$(ls -1t "$BACKUP_DIR"/*.sql.gz 2>/dev/null | head -n 1 || true)" ;;
    recent)
      printf '%s' "$VERIFY_RECENT" | grep -qE '^[0-9]+$' || die "--verify N 里的 N 必须是正整数"
      [ "$VERIFY_RECENT" -ge 1 ] || die "回溯份数必须 >= 1"
      VERIFY_LIST="$(ls -1t "$BACKUP_DIR"/*.sql.gz 2>/dev/null | head -n "$VERIFY_RECENT" || true)"
      ;;
    file) VERIFY_LIST="$VERIFY_FILE" ;;
    *) die "未知演练目标：$VERIFY_TARGET" ;;
  esac
  [ -n "$VERIFY_LIST" ] || die "没有可演练的快照（$BACKUP_DIR）"
}

# 抽样资金流水：从恢复库取最近 N 条，逐条到生产库比对金额，确认快照与生产同源
verify_sample_flows() {
  local ids id tmp_amt prod_amt checked=0
  if ! has_table "$TMPDB" wallet_record || ! has_table "$DB_NAME" wallet_record; then
    log "  ⚠️ wallet_record 不存在，跳过抽样流水校验"
    return 0
  fi
  ids="$(sql_n "SELECT id FROM \`$TMPDB\`.wallet_record ORDER BY createdAt DESC, id DESC LIMIT $VERIFY_SAMPLE_ROWS")"
  if [ -z "$ids" ]; then
    log "  ℹ️ wallet_record 无流水，跳过抽样"
    return 0
  fi
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    tmp_amt="$(sql_s "SELECT amountCents FROM \`$TMPDB\`.wallet_record WHERE id='$id' LIMIT 1")"
    prod_amt="$(sql_s "SELECT amountCents FROM \`$DB_NAME\`.wallet_record WHERE id='$id' LIMIT 1")"
    [ -n "$prod_amt" ] || die "抽样流水 $id 在生产库不存在（快照与生产不是同一条数据链）"
    [ "$tmp_amt" = "$prod_amt" ] || die "抽样流水 $id 金额不一致（恢复=$tmp_amt 生产=$prod_amt）"
    checked=$((checked + 1))
  done <<< "$ids"
  log "  📎 抽样流水：wallet_record 最近 $checked 条与生产逐条一致"
}

# 迁移版本核验：恢复库的迁移记录必须是生产迁移集合的子集
verify_migrations() {
  local prod_mig restore_mig prod_latest restore_latest missing extra
  if ! has_table "$DB_NAME" knex_migrations; then
    log "  ⚠️ 生产库无 knex_migrations，跳过迁移版本核验"
    return 0
  fi
  has_table "$TMPDB" knex_migrations || die "恢复库缺少 knex_migrations（快照不完整）"
  prod_mig="$(row_count "$DB_NAME" knex_migrations)"
  restore_mig="$(row_count "$TMPDB" knex_migrations)"
  prod_latest="$(sql_s "SELECT name FROM \`$DB_NAME\`.knex_migrations ORDER BY batch DESC, name DESC LIMIT 1")"
  restore_latest="$(sql_s "SELECT name FROM \`$TMPDB\`.knex_migrations ORDER BY batch DESC, name DESC LIMIT 1")"
  missing="$(comm -23 \
    <(sql_n "SELECT name FROM \`$TMPDB\`.knex_migrations" | LC_ALL=C sort -u) \
    <(sql_n "SELECT name FROM \`$DB_NAME\`.knex_migrations" | LC_ALL=C sort -u) || true)"
  [ -z "$missing" ] || die "恢复库存在生产库没有的迁移版本：$(printf '%s' "$missing" | tr '\n' ' ')"
  [ "$restore_mig" -le "$prod_mig" ] || die "迁移记录数异常（恢复=$restore_mig > 生产=$prod_mig）"
  log "  🧱 迁移：恢复=$restore_mig/$prod_mig 版本=${restore_latest:-<空>}（生产最新=${prod_latest:-<空>}）"
  if [ "$restore_mig" -lt "$prod_mig" ]; then
    extra=$((prod_mig - restore_mig))
    log "  ℹ️ 快照生成后生产又执行了 $extra 个迁移（允许，说明快照不是最新结构）"
  fi
  VERIFY_MIG_VERSION="${restore_latest:-unknown}"
  VERIFY_MIG_COUNT="$restore_mig"
}

# 关键资金表行数：恢复库非空、且不超过生产
verify_money_tables() {
  local t prod_c tmp_c report=""
  for t in $VERIFY_MONEY_TABLES; do
    if ! has_table "$DB_NAME" "$t"; then
      log "  ⚠️ 生产无 $t，跳过"
      continue
    fi
    prod_c="$(row_count "$DB_NAME" "$t")"
    if ! has_table "$TMPDB" "$t"; then
      [ "$prod_c" = "0" ] || die "关键资金表 $t 在恢复库缺失（生产 $prod_c 行）"
      log "  $t：恢复=缺失 生产=0（生产为空，忽略）"
      continue
    fi
    tmp_c="$(row_count "$TMPDB" "$t")"
    [ "$tmp_c" -le "$prod_c" ] || die "表 $t 行数异常（恢复=$tmp_c > 生产=$prod_c）"
    if [ "$tmp_c" = "0" ] && [ "$prod_c" != "0" ]; then
      # 最新快照与生产几乎同时，资金表为空说明备份丢数据，必须阻断；
      # 历史快照里的空表可能只是「当时还没有数据」，只告警不阻断，保证演练可重复回溯。
      if [ "$VERIFY_STRICT_EMPTY" = "1" ]; then
        die "关键资金表 $t 在恢复库为空（生产 $prod_c 行）"
      fi
      log "  ⚠️ $t 在恢复库为空（生产 $prod_c 行）：历史快照可能早于该表写入"
    fi
    report="$report $t=$tmp_c/$prod_c"
  done
  log "  💰 关键资金表行数（恢复/生产）：${report:-无}"
  VERIFY_MONEY_REPORT="$(printf '%s' "$report" | sed 's/^ //')"
}

verify_one() {
  local src="$1" start_s elapsed base prod_n tmp_n tmp_c prod_c restore_only struct_diff src_abs
  local restore_sum prod_sum
  start_s="$(date +%s)"
  CUR_SNAP="$(basename "$src")"
  [ -f "$src" ] || die "快照不存在：$src"
  gzip -t "$src" || die "快照 gzip 校验失败：$src"
  src_abs="$(cd "$(dirname "$src")" && pwd)/$(basename "$src")"
  # 最新快照才与生产「同一时刻」可比，资金表为空即视为备份丢数据；历史快照只告警
  if [ "$src_abs" = "$VERIFY_NEWEST" ]; then VERIFY_STRICT_EMPTY=1; else VERIFY_STRICT_EMPTY=0; fi

  TMPDB="${RESTORE_DB_PREFIX:-promo_hub_restore_check_$(date +%Y%m%d_%H%M%S)_$$}"
  [ "$TMPDB" != "$DB_NAME" ] || die "临时库名不能与生产库相同"

  log "🧪 恢复演练（$VERIFY_DEPTH）：快照=$CUR_SNAP 临时库=$TMPDB"
  mysql --defaults-extra-file="$CNF" -e \
    "CREATE DATABASE \`$TMPDB\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" \
    || die "创建演练库失败：请确认 $DB_USER 有 CREATE/DROP DATABASE 权限（GRANT ALL PRIVILEGES ON \`promo\\_hub\\_restore\\_check\\_%\`.* TO '$DB_USER'@'%'; 演练只在隔离库执行，不碰 $DB_NAME）"

  zcat "$src" | mysql --defaults-extra-file="$CNF" "$TMPDB" || die "导入临时库失败"
  log "  📥 导入完成，开始核验"

  # 1) 表结构：dump 里声明的表必须全部落库
  # 两侧都必须用 LC_ALL=C 排序：服务端 locale 与 MySQL 排序规则都会让同名表排出不同顺序，
  # 从而把「完全一致」误判成「结构不一致」（发布期演练会因此误阻断）。
  struct_diff="$(diff <(zcat "$src" | grep -oE '^CREATE TABLE `[^`]+`' | sed 's/^CREATE TABLE `//; s/`$//' | LC_ALL=C sort -u) \
    <(db_table_names "$TMPDB") || true)"
  [ -z "$struct_diff" ] || die "表结构不一致：$struct_diff"

  # 2) 表数量：恢复库不允许出现生产没有的表（生产多出的表来自快照后的新迁移，允许）
  prod_n="$(prod_table_count)"
  tmp_n="$(db_table_count "$TMPDB")"
  restore_only="$(comm -23 <(db_table_names "$TMPDB") <(db_table_names "$DB_NAME") || true)"
  [ -z "$restore_only" ] || die "恢复库存在生产库没有的表：$(printf '%s' "$restore_only" | tr '\n' ' ')"
  [ "$tmp_n" -le "$prod_n" ] || die "表数量异常（恢复=$tmp_n > 生产=$prod_n）"
  log "  🗂️ 表：恢复=$tmp_n 生产=$prod_n（生产多出 $((prod_n - tmp_n)) 张，允许）"

  # 3) 迁移版本 + 4) 关键资金表行数
  verify_migrations
  verify_money_tables

  # 5) 深度演练：抽样流水 + 钱包余额合计
  if [ "$VERIFY_DEPTH" = "deep" ]; then
    verify_sample_flows
    if has_table "$TMPDB" user_wallet; then
      tmp_c="$(row_count "$TMPDB" user_wallet)"
      prod_c="$(row_count "$DB_NAME" user_wallet)"
      restore_sum="$(sql_s "SELECT COALESCE(SUM(availableCents+pendingCents+frozenCents+withdrawnCents),0) FROM \`$TMPDB\`.user_wallet")"
      prod_sum="$(sql_s "SELECT COALESCE(SUM(availableCents+pendingCents+frozenCents+withdrawnCents),0) FROM \`$DB_NAME\`.user_wallet")"
      log "  🏦 钱包：恢复=$tmp_c 户/合计 $restore_sum 分 生产=$prod_c 户/合计 $prod_sum 分"
      [ "$tmp_c" -le "$prod_c" ] || die "user_wallet 行数异常（恢复=$tmp_c > 生产=$prod_c）"
    fi
  fi

  elapsed=$(( $(date +%s) - start_s ))
  log "✅ 演练通过：快照=$CUR_SNAP 表=$tmp_n/$prod_n 迁移=${VERIFY_MIG_VERSION:-?}(${VERIFY_MIG_COUNT:-?}) 耗时=${elapsed}s"
  printf '%s depth=%s snapshot=%s tables=%s/%s migrations=%s latest=%s rows=[%s] elapsed=%ss result=PASS\n' \
    "$(date -Is)" "$VERIFY_DEPTH" "$CUR_SNAP" "$tmp_n" "$prod_n" "${VERIFY_MIG_COUNT:-?}" "${VERIFY_MIG_VERSION:-?}" \
    "${VERIFY_MONEY_REPORT:-}" "$elapsed" > "$BACKUP_DIR/.last_verify"
  rm -f "$BACKUP_DIR/.last_verify_error"
  VERIFY_SUMMARY="${VERIFY_SUMMARY}${VERIFY_SUMMARY:+, }${CUR_SNAP}(表 $tmp_n/$prod_n 迁移 ${VERIFY_MIG_VERSION:-?} 耗时 ${elapsed}s PASS)"

  mysql --defaults-extra-file="$CNF" -e "DROP DATABASE IF EXISTS \`$TMPDB\`" || die "演练库删除失败，请手工 drop：$TMPDB"
  TMPDB=""
  log "🧹 演练库已删除"
}

resolve_verify_list
log "演练计划：$VERIFY_DEPTH，共 $(printf '%s\n' "$VERIFY_LIST" | wc -l | tr -d ' ') 份快照"
while IFS= read -r snap; do
  [ -n "$snap" ] || continue
  verify_one "$snap"
done <<< "$VERIFY_LIST"

log "✅ 全部演练通过：$VERIFY_SUMMARY"

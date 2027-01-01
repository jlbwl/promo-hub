#!/bin/bash
# ============================================================
# 生产服务器首次初始化脚本（与 DEPLOY.md 的真实发布架构对齐）
#
# 用途：全新机器上执行一次，准备 Nginx / Node 22 / PM2 / 目录基线 / 备份定时任务。
# 不做的事：不拉代码、不构建、不直接覆盖线上 Nginx 配置（除非 FORCE_NGINX=1）。
#
# 用法：
#   bash scripts/setup-server.sh
#   FORCE_NGINX=1 DOMAIN_NAMES="www.example.com example.com" bash scripts/setup-server.sh
#
# 前置：以 root 执行；服务器可访问外网（安装软件与 NodeSource）。
# ============================================================

set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/www/wwwroot/promo-hub}"
CERT_DIR="${CERT_DIR:-/etc/nginx/ssl}"
NGINX_CONF="/etc/nginx/conf.d/promo-hub.conf"
VOUCHER_DIR="/www/wwwroot/promo-settlement-data/vouchers"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NGINX_TEMPLATE="${SCRIPT_DIR}/../config/nginx.conf.template"

DOMAIN_NAMES="${DOMAIN_NAMES:-www.jlbtg.cn jlbtg.cn}"
SSL_CERT_PATH="${SSL_CERT_PATH:-${CERT_DIR}/www.jlbtg.cn.pem}"
SSL_KEY_PATH="${SSL_KEY_PATH:-${CERT_DIR}/www.jlbtg.cn.key}"
ACME_ROOT="${ACME_ROOT:-/var/www/html}"
API_URL="${API_URL:-http://127.0.0.1:3000/}"

log()  { printf '[setup] %s\n' "$*"; }
warn() { printf '[setup][warn] %s\n' "$*" >&2; }
die()  { printf '[setup][error] %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "请以 root 执行（sudo bash scripts/setup-server.sh）"

# ---------------------------------------------------------------- 1. 基础软件
install_pkg() {
  if command -v dnf >/dev/null 2>&1; then
    dnf install -y "$@"
  elif command -v yum >/dev/null 2>&1; then
    yum install -y "$@"
  elif command -v apt-get >/dev/null 2>&1; then
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  else
    die "未识别的包管理器（需要 dnf/yum/apt-get）"
  fi
}

log "安装基础工具与 Nginx"
install_pkg curl git tar gzip cron nginx mysql

# ---------------------------------------------------------------- 2. Node 22
NODE_MAJOR="$(node -v 2>/dev/null | sed 's/^v//; s/\..*//' || true)"
if [ -z "${NODE_MAJOR}" ] || [ "${NODE_MAJOR}" -lt 22 ]; then
  log "安装 Node.js 22（当前：${NODE_MAJOR:-未安装}）"
  if command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    install_pkg nodejs
  else
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    install_pkg nodejs
  fi
else
  log "Node.js 已满足要求：$(node -v)"
fi
[ "$(node -v | sed 's/^v//; s/\..*//')" -ge 22 ] || die "Node.js 主版本必须 ≥ 22"

# ---------------------------------------------------------------- 3. PM2
if ! command -v pm2 >/dev/null 2>&1; then
  log "安装 PM2"
  npm install -g pm2
fi
pm2 install pm2-logrotate >/dev/null 2>&1 || warn "pm2-logrotate 安装失败（可稍后手动执行 pm2 install pm2-logrotate）"
pm2 set pm2-logrotate:max_size 10M >/dev/null
pm2 set pm2-logrotate:retain 7 >/dev/null
pm2 set pm2-logrotate:compress false >/dev/null
pm2 set pm2-logrotate:rotateInterval '0 0 * * *' >/dev/null

# ---------------------------------------------------------------- 4. 目录基线
log "创建发布目录基线：${DEPLOY_DIR}"
mkdir -p \
  "${DEPLOY_DIR}/releases" \
  "${DEPLOY_DIR}/incoming" \
  "${DEPLOY_DIR}/deploy" \
  "${DEPLOY_DIR}/config" \
  "${DEPLOY_DIR}/backups/db" \
  "${DEPLOY_DIR}/data/uploads" \
  "${CERT_DIR}" \
  "${VOUCHER_DIR}"
chmod 700 "${DEPLOY_DIR}/backups"

# ---------------------------------------------------------------- 5. Nginx
systemctl enable nginx >/dev/null 2>&1 || true
systemctl start nginx >/dev/null 2>&1 || true

if [ -f "${NGINX_TEMPLATE}" ]; then
  if [ -f "${NGINX_CONF}" ] && [ "${FORCE_NGINX:-0}" != "1" ]; then
    warn "已存在 ${NGINX_CONF}，跳过生成（如需按模板覆盖请设置 FORCE_NGINX=1）"
  else
    log "按模板生成 ${NGINX_CONF}"
    [ -f "${NGINX_CONF}" ] && cp -a "${NGINX_CONF}" "${NGINX_CONF}.bak.$(date +%Y%m%d_%H%M%S)"
    sed -e "s|\${DOMAIN_NAMES}|${DOMAIN_NAMES}|g" \
        -e "s|\${SSL_CERT_PATH}|${SSL_CERT_PATH}|g" \
        -e "s|\${SSL_KEY_PATH}|${SSL_KEY_PATH}|g" \
        -e "s|\${ACME_ROOT}|${ACME_ROOT}|g" \
        -e "s|\${API_URL}|${API_URL}|g" \
        -e "s|\${PROJECT_ROOT}|${DEPLOY_DIR}|g" \
        "${NGINX_TEMPLATE}" > "${NGINX_CONF}"
  fi
  nginx -t && systemctl reload nginx
else
  warn "未找到 Nginx 模板 ${NGINX_TEMPLATE}"
  warn "请从仓库 config/nginx.conf.template 生成 ${NGINX_CONF} 后再 nginx -t && systemctl reload nginx"
fi

# ---------------------------------------------------------------- 6. 数据库备份定时任务
log "配置数据库每日备份 cron（03:30）与恢复演练 cron（04:10）"
cat > /etc/cron.d/promo-db-backup <<EOF
SHELL=/bin/bash
PATH=/sbin:/bin:/usr/sbin:/usr/bin:/usr/local/bin
30 3 * * * root bash ${DEPLOY_DIR}/deploy/db-backup.sh daily >> /var/log/promo-db-backup.log 2>&1
10 4 * * * root bash ${DEPLOY_DIR}/deploy/db-backup.sh --verify latest --deep >> /var/log/promo-db-verify.log 2>&1
EOF
chmod 644 /etc/cron.d/promo-db-backup

# ---------------------------------------------------------------- 7. 防火墙
if command -v firewall-cmd >/dev/null 2>&1; then
  log "放行 http/https"
  firewall-cmd --permanent --add-service=http >/dev/null
  firewall-cmd --permanent --add-service=https >/dev/null
  firewall-cmd --reload >/dev/null
elif command -v ufw >/dev/null 2>&1; then
  log "放行 Nginx Full"
  ufw allow 'Nginx Full' >/dev/null
fi

# ---------------------------------------------------------------- 8. 后续步骤
cat <<EOF

服务器初始化完成。接下来的动作（详见 DEPLOY.md）：
  1. 准备 SSL 证书：${SSL_CERT_PATH} / ${SSL_KEY_PATH}
  2. 在 GitHub 仓库 Settings → Secrets and variables → Actions 配置
     DB_* / JWT_SECRET / OSS_* / SERVER_HOST / SERVER_USER / SERVER_SSH_KEY 等
  3. 首次发布由部署工作流完成：构建 → OSS → ECS 拉取 → releases/ + current 原子切换
  4. 发布后验收：
       curl -fsS https://${DOMAIN_NAMES%% *}/api/health
       pm2 list | grep promo-api
EOF

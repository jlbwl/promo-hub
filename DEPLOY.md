# 生产环境部署文档

## 一、系统环境

| 项目 | 配置 |
|------|------|
| 操作系统 | Alibaba Cloud Linux 3.2104 LTS |
| 内核版本 | 5.10.134-19.3.al8.x86_64 |
| 架构 | x86_64 |

## 二、关键软件版本（CI/CD 必须匹配）

| 软件 | 版本 | 说明 |
|------|------|------|
| Node.js | 22.x（当前 22.14.0） | CI 固定 22，仓库 `.nvmrc` 与 `engines` 均为 22；部署脚本会校验服务器 Node 主版本 ≥ 22 |
| Nginx | 1.20.1 | Web 服务器 |
| PM2 | 7.0.3 | 进程管理 |
| Git | 2.43.7 | 版本控制 |
| pnpm | >= 10 | 本地 / CI 包管理器；服务器不装 pnpm，产物依赖用 `npm ci` 安装 |

## 三、服务配置

| 服务 | 状态 | 启动方式 |
|------|------|----------|
| nginx | active | systemctl start nginx |
| MySQL | 阿里云 RDS（托管，不在本机） | 控制台管理，本机无 mysqld |
| promo-api | online | PM2 管理（fork 模式，单实例） |

## 四、项目结构

```
/www/wwwroot/promo-hub/
├── current -> releases/<ts>_<sha>   # 原子切换的符号链接（线上唯一入口）
├── releases/                        # 每次发布一个独立目录，保留最近 5 个
│   └── 20261119_081317_2de3dfd/
│       ├── admin/admin-dist/        # 管理后台构建产物
│       ├── manager/manager-dist/    # 经理端构建产物
│       ├── user/user-dist/          # 用户端构建产物
│       ├── api/                     # Node.js 后端（index.js 入口 + .env + node_modules）
│       ├── shared/                  # 内联的 @promo/shared 产物
│       └── RELEASE                  # 本次发布元数据（sha / release / deployed_at）
├── incoming/                        # CI 上传产物的临时目录（每次发布前清空）
├── deploy/                          # 服务器侧脚本（deploy-remote.sh、db-backup.sh）
├── config/                          # nginx 模板（仅首次建站使用，不覆盖已有配置）
├── data/uploads/                    # 上传文件（发布目录之外，避免被发布覆盖）
├── backups/                         # 发布前文件备份 + 数据库快照（db/）
├── RELEASE                          # 当前线上 commit sha（纯文本）
└── releases/.previous               # 上一个可用 release，供 --rollback 使用
```

## 五、Nginx 配置要点

### 配置管理方式

**重要改进**: 现在使用模板文件管理 Nginx 配置，而非硬编码。

- **模板文件**: `config/nginx.conf.template`（已纳入版本控制）
- **线上配置**: `/etc/nginx/conf.d/promo-hub.conf`（人工维护，不在 Git）
- **生效规则**: 部署只上传模板；服务器已有站点配置时**不会覆盖**，修改 nginx 需人工改 `/etc/nginx/conf.d/promo-hub.conf` 后 `nginx -t && nginx -s reload`（每次部署前会自动备份到 `backups/pre-deploy-<ts>/`）

### 模板变量说明

| 变量名 | 说明 | 默认值 |
|--------|------|--------|
| `DOMAIN_NAMES` | 域名列表 | `www.jlbtg.cn jlbtg.cn` |
| `SSL_CERT_PATH` | SSL 证书路径 | `/etc/nginx/ssl/www.jlbtg.cn.pem` |
| `SSL_KEY_PATH` | SSL 密钥路径 | `/etc/nginx/ssl/www.jlbtg.cn.key` |
| `ACME_ROOT` | ACME 验证路径 | `/var/www/html` |
| `API_URL` | API 反向代理地址 | `http://127.0.0.1:3000` |
| `PROJECT_ROOT` | 项目根目录 | `/www/wwwroot/promo-hub` |

### Nginx 配置模板内容

```nginx
# Nginx 配置模板文件
# 在部署时通过变量替换生成实际配置

server {
    listen 80;
    server_name ${DOMAIN_NAMES};
    gzip on;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript image/svg+xml;
    gzip_min_length 1024;
    
    # Let's Encrypt ACME 验证路径 (必须保持在 HTTP)
    location /.well-known/acme-challenge/ {
        root ${ACME_ROOT};
        allow all;
    }
    
    # 所有其他 HTTP 请求重定向到 HTTPS
    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name ${DOMAIN_NAMES};
    gzip on;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript image/svg+xml;
    gzip_min_length 1024;

    # SSL 证书配置
    ssl_certificate ${SSL_CERT_PATH};
    ssl_certificate_key ${SSL_KEY_PATH};

    # SSL 安全配置
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:DHE-RSA-AES128-GCM-SHA256:DHE-RSA-AES256-GCM-SHA384;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    # HSTS (HTTP Strict Transport Security)
    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;

    # Favicon: Serve from user directory by default
    location ~* ^/favicon\.(ico|svg|png)$ {
        alias ${PROJECT_ROOT}/user/;
        expires 30d;
        add_header Cache-Control "public, immutable";
        try_files $uri $uri/ =404;
    }

    # 管理员后台 (最优先)
    location /admin/ { alias ${PROJECT_ROOT}/admin/; index index.html; try_files $uri $uri/ /admin/index.html; }

    # 渠道经理后台
    location /manager/ { alias ${PROJECT_ROOT}/manager/; index index.html; try_files $uri $uri/ /manager/index.html; }

    # 用户端
    location /user/ { alias ${PROJECT_ROOT}/user/; index index.html; try_files $uri $uri/ /user/index.html; }

    # API 反向代理
    location /api/ { proxy_pass ${API_URL}/; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header X-Forwarded-Proto $scheme; }

    # 根路径精确匹配 - 跳转到 /user/
    location = / { return 302 /user/; }
}
```

### 关键配置项（实际生效值）
- **域名**: `www.jlbtg.cn` / `jlbtg.cn`
- **SSL 证书**: 
  - `/etc/nginx/ssl/www.jlbtg.cn.pem`
  - `/etc/nginx/ssl/www.jlbtg.cn.key`
- **API 代理**: `/api/` → `http://127.0.0.1:3000`
- **前端路由**: SPA 需要 `try_files $uri $uri/ /index.html` 支持

### 手动从模板生成配置（仅首次建站）

⚠️ 以下命令会**覆盖**现有 `/etc/nginx/conf.d/promo-hub.conf`，线上已有配置时不要执行；日常修改请直接编辑该文件。

```bash
# 使用 sed 替换变量生成配置
cd /www/wwwroot/promo-hub
sed -e 's|\${DOMAIN_NAMES}|www.jlbtg.cn jlbtg.cn|g' \
    -e 's|\${SSL_CERT_PATH}|/etc/nginx/ssl/www.jlbtg.cn.pem|g' \
    -e 's|\${SSL_KEY_PATH}|/etc/nginx/ssl/www.jlbtg.cn.key|g' \
    -e 's|\${ACME_ROOT}|/var/www/html|g' \
    -e 's|\${API_URL}|http://127.0.0.1:3000|g' \
    -e 's|\${PROJECT_ROOT}|/www/wwwroot/promo-hub|g' \
    config/nginx.conf.template > /etc/nginx/conf.d/promo-hub.conf

# 验证配置
nginx -t

# 重载 Nginx
nginx -s reload
```

## 六、环境变量（服务器 `.env` 与 GitHub Secrets 分离）

> 实际部署链路：CI 只通过 GitHub Secrets 获取「连接服务器 + 从 OSS 拉取产物」所需的凭据；
> 业务密钥（数据库、JWT、管理员、短信、OCR、Redis 等）**不经过 GitHub Secrets**。
> 服务器上的 `releases/<ts>_<sha>/.env` 从上一版继承，`scripts/deploy-remote.sh` 还会主动
> `unset` CI 透传的同名变量，避免 dotenv 覆盖服务器配置。

### 服务器 `.env`（业务配置，首次部署写入，发布不覆盖）

```bash
# 数据库配置
DB_HOST=rm-2zed47q2696h20ai9.mysql.rds.aliyuncs.com
DB_PORT=3306
DB_USER=promo_admin
DB_PASSWORD=<在服务器 .env 中填写>
DB_NAME=promo_hub

# 应用配置
PORT=3000
NODE_ENV=production
CORS_ORIGIN=https://www.jlbtg.cn,https://jlbtg.cn

# 鉴权密钥（必填，缺失时 API 启动失败）
JWT_SECRET=<在服务器 .env 中填写>

# 阿里云 OCR 配置（可选，未配置则回退本地识别）
ALIYUN_OCR_ACCESS_KEY_ID=<在服务器 .env 中填写，可选>
ALIYUN_OCR_ACCESS_KEY_SECRET=<在服务器 .env 中填写，可选>
ALIYUN_OCR_ENDPOINT=

# 阿里云 SMS 配置
ALIBABA_CLOUD_ACCESS_KEY_ID=<在服务器 .env 中填写>
ALIBABA_CLOUD_ACCESS_KEY_SECRET=<在服务器 .env 中填写>
ALIBABA_CLOUD_SMS_SIGN_NAME=<在服务器 .env 中填写>
ALIBABA_CLOUD_SMS_TEMPLATE_CODE=<在服务器 .env 中填写>

# Redis 配置（可选）
REDIS_HOST=<在服务器 .env 中填写，可选>
REDIS_PORT=6379
REDIS_PASSWORD=<在服务器 .env 中填写，可选>
REDIS_DB=0
DATA_DIR=/www/wwwroot/promo-hub/data

# 拉新激励开关与实名加密密钥（拉新功能上线前必填，灰度顺序见第十六节）
# REFERRAL_ENC_KEY=<openssl rand -base64 32>
# REFERRAL_HMAC_KEY=<openssl rand -base64 32>
```

### GitHub Secrets（仅部署通道与 OSS 凭据）

在 GitHub 仓库的 `Settings → Secrets and variables → Actions` 中配置。下表中的值只用于
连接服务器、分发与拉取构建产物，**不包含数据库/JWT/短信等业务密钥**。

| Secret 名称 | 说明 | 是否必需 |
|------------|------|----------|
| `SERVER_HOST` | 部署服务器 IP | ✅ |
| `SERVER_USER` | 部署用户名 | ✅ |
| `SERVER_SSH_KEY` | SSH 私钥 | ✅ |
| `SERVER_PORT` | SSH 端口 | ❌（默认 22） |
| `OSS_BUCKET` | 发布产物所在 OSS Bucket | ✅ |
| `OSS_INTERNAL_ENDPOINT` | ECS 内网 OSS endpoint（必须含 `-internal`） | ✅ |
| `OSS_ECS_RAM_ROLE` | ECS 实例 RAM 角色名 | ❌（默认 `EcsOssReadRole`） |
| `OSS_ENDPOINT` | OSS 公网 endpoint，仅失败清理时使用 | ❌ |
| `OSS_PREFIX` | OSS 对象前缀 | ❌（默认 `deploy`） |
| `ALIBABA_CLOUD_ACCESS_KEY_ID` | 阿里云 AK，仅失败清理时使用 | ❌ |
| `ALIBABA_CLOUD_ACCESS_KEY_SECRET` | 阿里云 AK Secret，仅失败清理时使用 | ❌ |
| `VITE_ICP_NUMBER` | ICP 备案号（构建期注入） | ❌ |
| `DATA_DIR` | 服务器数据目录覆盖值 | ❌ |
| `DOMAIN_NAMES` | 域名列表（空格分隔） | ❌（默认见 `deploy.yml`） |
| `SSL_CERT_PATH` | SSL 证书路径 | ❌（默认见 `deploy.yml`） |
| `SSL_KEY_PATH` | SSL 密钥路径 | ❌（默认见 `deploy.yml`） |
| `ACME_ROOT` | ACME 验证路径 | ❌（默认见 `deploy.yml`） |
| `API_URL` | 本机 API 地址 | ❌（默认见 `deploy.yml`） |

> 不要把 `DB_*`、`JWT_SECRET`、`ADMIN_*`、`ALIBABA_CLOUD_SMS_*`、`ALIYUN_OCR_*`、`REDIS_*`
> 配成 GitHub Secrets：部署工作流不会下发它们，`deploy-remote.sh` 还会主动 `unset`，
> 配了也不会生效。这些值只写在服务器 `.env` 中。

## 七、PM2 进程配置

### 进程信息
- **进程名**: `promo-api`
- **启动脚本**: `/www/wwwroot/promo-hub/current/api/index.js`
- **工作目录**: `/www/wwwroot/promo-hub/current/api`
- **运行模式**: fork（单实例；鉴权降级依赖进程内存，不能开 cluster）
- **内存上限**: `--max-memory-restart 600M`（由 deploy-remote.sh 启动时传入，超限自动重启）
- **配置保存**: 每次发布成功后自动 `pm2 save`

### 日志轮转（pm2-logrotate）

服务器已安装 `pm2-logrotate` 模块，当前参数（换机器需按此重装）：

```bash
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress false
pm2 set pm2-logrotate:rotateInterval '0 0 * * *'
pm2 install pm2-logrotate   # 新机器上先安装再设置以上参数
```

### PM2 常用命令

```bash
# 查看进程状态
pm2 list

# 重启服务
pm2 restart promo-api

# 查看日志
pm2 logs promo-api

# 保存当前进程列表
pm2 save --force

# 保存进程列表开机自启
pm2 startup

# 监控资源使用
pm2 monit
```

## 八、防火墙端口

**开放端口**: 20, 21, 22, 80, 443, 8888, 888, 39000-40000

```bash
# 查看防火墙状态
systemctl status firewalld

# 开放端口
firewall-cmd --permanent --add-port=80/tcp
firewall-cmd --permanent --add-port=443/tcp

# 重载防火墙
firewall-cmd --reload
```

## 九、CI/CD 部署流程

### 首次初始化服务器

全新机器上以 root 执行一次（幂等）：

```bash
scp scripts/setup-server.sh root@你的服务器IP:/tmp/
ssh root@你的服务器IP "bash /tmp/setup-server.sh"
```

脚本负责安装 Nginx / Node 22 / PM2 / pm2-logrotate / cron，创建 `releases/`、`incoming/`、`deploy/`、`config/`、`backups/db/`、`data/uploads/` 目录基线，并在能读到 `config/nginx.conf.template` 时生成站点配置（已有配置默认不覆盖，需 `FORCE_NGINX=1`）。脚本**不**拉代码、不构建、不发布；首次发布仍由部署工作流完成。

### 部署流程概述

代码推送到 `main` 后由 GitHub Actions 执行，**服务器上不做 `git pull` / `pnpm build`**，只接收构建产物并按「原子发布」切换：

```
1. 部署前检查（禁止 .env 等敏感文件进入仓库）
2. 代码质量检查（frozen-lockfile 安装 + type-check + lint + test + 生产依赖审计）
3. 构建应用（Admin / Manager / User / Shared / API），并校验部署包直接依赖与 pnpm 锁同源
4. 上传 scripts/deploy-remote.sh、scripts/db-backup.sh 到 $DEPLOY_DIR/deploy/
5. 预部署备份（.env / uploads / 结算凭证 / nginx 配置 → backups/pre-deploy-<ts>/）
6. 上传产物到 incoming/（rm:true 只作用于 incoming，不碰线上目录）
7. 在服务器执行 deploy-remote.sh：
   0) 预检（incoming、磁盘 ≥2G、Node 主版本 ≥22）
   1) 从 incoming 组装 releases/<ts>_<sha>/
   2) 继承并校验 .env
   3) 安装生产依赖（npm ci，按构建期生成的 lock）
   4) 迁移前数据库快照（失败即阻断发布）
   5) knex migrate:latest（只前进，失败即阻断，线上不切换）
   6) canary 探活（备用端口，ready 探针：DB 必须可用）
   7) 原子切换 current 符号链接（ln -sfn + mv -Tf）
   8) 启动并探活 API（ready），失败自动回滚到 releases/.previous
   9) 静态验收（三端 index.html / 资源 / body 哈希）
   10) 收尾（pm2 save、保留最近 5 个 release）
```

- 任一步失败：`trap` 自动把 `current` 切回 `releases/.previous` 并重启 API，站点保持上一个可用版本；
- **数据库不回滚**：迁移失败时用第 4 步生成的 `backups/db/pre-migrate-*.sql.gz` 人工恢复（见第十一节）；
- 保留策略：release 保留 5 个；数据库快照 pre-migrate 10 份、daily 14 份。

### 部署前备份

预部署备份由 workflow 自动完成（`backups/pre-deploy-<ts>/`，保留最近 5 份），内容包括 `.env`（600）、uploads、结算凭证、`/etc/nginx/conf.d/promo-hub.conf`。数据库备份由 `db-backup.sh` 在迁移前自动执行，无需手工干预。

### 手动执行 / 演练

```bash
cd /www/wwwroot/promo-hub
bash deploy/deploy-remote.sh --help          # 查看支持的模式
bash deploy/deploy-remote.sh --drill static  # 演练：静态验收失败 → 自动回滚
bash deploy/deploy-remote.sh --drill pm2     # 演练：API 启动失败 → 自动回滚
bash deploy/deploy-remote.sh --drill migrate # 演练：迁移失败 → 阻断发布、current 不变
```

### CI/CD 配置文件

- 部署：`.github/workflows/deploy.yml`
- 持续集成：`.github/workflows/ci.yml`

## 十、关键检查点

- ✅ Node.js 版本必须为 **22.x**（CI、`.nvmrc`、`engines`、服务器一致）
- ✅ 使用 **pnpm** 安装依赖（有 `pnpm-lock.yaml`，CI 走 `--frozen-lockfile`）；服务器产物依赖用 `npm ci`
- ✅ 业务环境变量必须在服务器 release 的 `.env` 中配置（不经 GitHub Secrets 注入）
- ✅ SSL 证书路径不能改变
- ✅ PM2 进程名保持 `promo-api`
- ✅ 数据库连接信息正确
- ✅ CORS 配置包含所有域名
- ✅ Nginx 配置以 `/etc/nginx/conf.d/promo-hub.conf` 为准；模板只在首次建站时使用，**不会覆盖已有配置**
- ✅ 业务密钥只保存在服务器 `.env`，GitHub Secrets 只存部署通道凭据，均不上传 Git
- ✅ 发布必须走 `releases/` + `current` 符号链接，禁止改回就地覆盖

## 十一、回滚方案

### 代码 / 服务回滚（推荐）

```bash
ssh root@www.jlbtg.cn
cd /www/wwwroot/promo-hub

# 查看可用 release 与上一个版本
bash deploy/deploy-remote.sh --list
cat releases/.previous

# 原子切回上一个 release 并重启 API（脚本内含 ready 探活与静态验收）
bash deploy/deploy-remote.sh --rollback          # 回滚到 .previous
bash deploy/deploy-remote.sh --rollback <release目录名>  # 回滚到指定版本
```

部署过程中任何一步失败时，`deploy-remote.sh` 的 `trap` 会自动执行同样的回滚，无需人工介入。

### 配置与密钥不会随回滚倒退

每次发布都会把当前 `current/api/.env` 复制到新 release；`--rollback` 也会用**回滚前正在使用的那份 `.env`** 覆盖目标 release。因此回滚只回代码，不会把数据库密码、`JWT_SECRET`、短信/拉新密钥一起回退到历史值。

- 回滚后继续沿用当前密钥：无需额外操作（脚本已保留）。
- 已轮换密钥再回滚：先确认旧 release 的代码兼容新配置，再执行 `--rollback`；脚本会保留新 `.env`。
- 必须回退某个密钥：只能人工编辑 `current/api/.env`，再 `pm2 reload promo-api`。
- 轮换 `JWT_SECRET` 会让所有已签发的 access token 立即失效，用户需要重新登录，这是预期行为；轮换后请用健康检查与一次真实登录验证。

### 数据库不回滚

迁移只前进，回滚脚本**不会**恢复数据库。若迁移本身有破坏性：

```bash
# 1. 确认要恢复的快照（迁移前生成）
ls -lt /www/wwwroot/promo-hub/backups/db/pre-migrate-*.sql.gz | head

# 2. 停 API 写入
pm2 stop promo-api

# 3. 用快照覆盖生产库（务必先确认 DB_NAME 与连接串）
gunzip -c /www/wwwroot/promo-hub/backups/db/pre-migrate-<ts>_<sha>.sql.gz \
  | mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -p "$DB_NAME"

# 4. 启动并验收
pm2 start promo-api
curl -fsS https://www.jlbtg.cn/api/health
```

### Nginx 配置回滚

```bash
cp /www/wwwroot/promo-hub/backups/pre-deploy-<ts>/promo-hub.conf /etc/nginx/conf.d/promo-hub.conf
nginx -t && nginx -s reload
```

## 十二、健康检查

### 检查服务状态

```bash
# 检查系统服务状态
systemctl is-active nginx

# 检查 PM2 进程
pm2 list

# 检查 Nginx 配置
nginx -t

# 检查端口监听
ss -tlnp | grep -E ':(80|443|3000)'
```

### HTTP 健康检查

```bash
# 就绪探针：DB 不可用返回 503；Redis 不可用返回 200 + degraded:true
curl -fsS https://www.jlbtg.cn/api/health | jq .
# {"code":0,"message":"ok","data":{"ready":true,"degraded":false,
#  "checks":{"db":{"ok":true,"latencyMs":1},"redis":{"ok":true,"latencyMs":1}},"uptime":...}}

# 存活探针：只表示进程能响应，恒 200
curl -fsS https://www.jlbtg.cn/api/health/live

# 诊断提示：
# - ready=false / 503 → 数据库问题，先查 RDS 连通性与 DB_* 配置
# - degraded=true     → Redis 不可用，站点已降级到进程内缓存（refresh token 重启失效）
```

### 日志检查

```bash
# PM2 日志
pm2 logs promo-api --lines 50

# Nginx 访问日志
tail -50 /var/log/nginx/access.log

# Nginx 错误日志
tail -50 /var/log/nginx/error.log
```

## 十三、数据库迁移注意事项

迁移由部署脚本自动执行（`knex migrate:latest`），**执行前必有一份可恢复快照**；快照失败会阻断发布。

```bash
# 手动备份（脚本用法）
bash deploy/db-backup.sh pre-migrate current/api/.env <sha>  # 迁移前快照
bash deploy/db-backup.sh daily                              # 每日备份（cron 03:30）
bash deploy/db-backup.sh --list                             # 列出快照
bash deploy/db-backup.sh --verify backups/db/<file>.sql.gz  # 恢复到临时库并比对行数，完成后自动 drop
```

- 备份位置：`/www/wwwroot/promo-hub/backups/db/`，pre-migrate 保留 10 份、daily 保留 14 份；
- 定时任务：`/etc/cron.d/promo-db-backup`（每日 03:30，日志 `/var/log/promo-db-backup.log`）；
- 迁移只前进，失败时用迁移前快照人工恢复（见第十一节）。

## 十四、性能优化建议

### PM2 运行模式

当前固定 **fork 单实例**（`deploy-remote.sh` 中 `pm2 start ... --max-memory-restart 600M`）：鉴权在 Redis 不可用时会降级到进程内缓存，多实例/cluster 会让各进程状态不一致，**不要改成 `-i max`**。

```bash
# 查看 CPU / 内存
pm2 monit

# 查看进程列表（确认 max_memory_restart 生效）
pm2 jlist | jq '.[] | {name, pm2_env: {max_memory_restart: .pm2_env.max_memory_restart}}'
```

### Nginx 缓存配置

```nginx
# 静态资源缓存
location ~* \.(js|css|png|jpg|jpeg|gif|ico|svg)$ {
    expires 30d;
    add_header Cache-Control "public, immutable";
}
```

## 十五、监控告警

### 设置监控脚本

```bash
#!/bin/bash
# check_health.sh

# 检查服务状态
if ! pm2 list | grep -q "promo-api.*online"; then
    echo "promo-api is down!" | mail -s "Alert: promo-api down" admin@example.com
fi

# 检查磁盘空间
DISK_USAGE=$(df / | tail -1 | awk '{print $5}' | sed 's/%//')
if [ $DISK_USAGE -gt 90 ]; then
    echo "Disk usage is ${DISK_USAGE}%!" | mail -s "Alert: Disk usage high" admin@example.com
fi
```

## 十六、拉新激励灰度上线与回退（阶段 7）

### 16.1 前置条件

- 迁移 0035–0044 随本次发布自动执行（部署脚本先快照再迁移）；发布时 **全部拉新开关保持 off**，代码先上线、资金能力后开。
- `0044_referral_activation_time` 为邀请关系增加 `activatedAt`（节点 1 审核通过时间）：节点 2 的 90 天窗口改为从该时间起算的固定区间（此前锚点是绑定时间且为滚动窗口）；存量 active/frozen 关系按实名审核时间回填，缺失时回退 `updatedAt`。
- 生产 `.env` 增加两个密钥（缺失时实名加密在生产环境直接抛错，节点 1 与实名审核不可用）：

```bash
openssl rand -base64 32   # REFERRAL_ENC_KEY
openssl rand -base64 32   # REFERRAL_HMAC_KEY
```

- 写入服务器 `/www/wwwroot/promo-hub/current/api/.env`（权限 600），下次发布自动继承到新 release；不要提交到仓库。
- `REFERRAL_ENC_KEY` 加密姓名/身份证/支付宝账号（AES-256-GCM），`REFERRAL_HMAC_KEY` 用于身份证查重与自邀判定。**上线后不得随意更换**：换 ENC 会导致存量实名与收款信息无法解密；换 HMAC 会导致重复证件与自邀判定失效。确需轮换需人工解密存量数据后用新密钥重加密。
- 开关清单（初始全部关闭）：

```bash
REFERRAL_BIND_ENABLED=false
REFERRAL_NODE1_ENABLED=false
REFERRAL_LEVEL_ENABLED=false
REFERRAL_PREPAY_BONUS_ENABLED=false
REFERRAL_SHARE_ENABLED=false
REFERRAL_SHARE_MODE=off
REFERRAL_WITHDRAW_ENABLED=false
REFERRAL_JOBS_ENABLED=true
```

- 开关为进程启动时读取，改完 `.env` 必须 `pm2 restart promo-api` 生效；无需重新构建或发布。

### 16.2 灰度顺序

| 步骤 | 开关变更 | 观察期 | 通过标准 |
|---|---|---|---|
| 0 | 全部 off 发布 | 1 天 | `/api/health` ready；用户端无邀请入口；管理端拉新页可打开、提现列表为空 |
| 1 | `BIND=true` | 3 天 | 新注册带码生成 `pending_verify` 关系；老账号带码登录关系表零新增 |
| 2 | `NODE1=true` | 3 天 | 实名通过后节点 1 仅发一次；自邀关系转 `invalid` 且无流水 |
| 3 | `LEVEL=true`、`PREPAY_BONUS=true` | 1 周 | 管理端等级与用户端一致；每日等级重算任务 `job_runs` 为 success |
| 4 | `SHARE=true`、`SHARE_MODE=shadow` | 2 周 | 逐单影子核验 `ok`；四余额零变动；对账日任务无差异 |
| 5 | `SHARE_MODE=live` | 1 周 | 首笔分成金额与快照一致；`pendingCents` 同步增加；驳回冲正正确 |
| 6 | `WITHDRAW=true` | 首批人工盯盘 | 审核 → 批次 → 支付宝转账 → 已打款；CSV 仅含掩码账号 |

影子核验：管理端「拉新管理 → 对账与任务」页面选日期范围查看，或直接调用：

```bash
# 需管理员登录态
curl -fsS "https://www.jlbtg.cn/api/admin/referral/shadow-report?startDate=2026-11-26&endDate=2026-12-09" \
  -H "Authorization: Bearer <token>" | jq '{status, shadowRecords, shadowAmountCents, mismatches, liveModeRecords}'
```

- `ok`：影子流水逐单按 `calcSnapshot` 重算金额一致，且无实盘流水；
- `mismatch`：差异订单号逐条列出，先查结算逻辑再考虑推进；
- `live_detected`：影子期出现 `isShadow=0` 的分成流水，必须停止推进并排查是否误开 live；
- `no_data`：区间内无影子流水，检查 `SHARE_ENABLED` 与结算任务。

### 16.3 回退（无需回滚代码/数据）

- 任一阶段异常：把对应开关改回 `false` 并 `pm2 restart promo-api`。开关互相独立，可只关单一能力。
- `SHARE_MODE=off` 立即停止新分成；已入账流水与余额保留，订单驳回冲正逻辑保持生效（已入账的分成仍会按三态冲正）。
- 涉及资金异常时先 `SHARE_MODE=off` + `WITHDRAW_ENABLED=false`，再排查；开关未关前不要重跑结算或提现批次任务。
- **不建议回滚 release**：迁移只前进，旧代码不认识新表新列；代码回滚按第十一节处理，数据库保持现状。
- 影子期出现 `live_detected` 或未消除的 `mismatch` 时，禁止切换到 live。

## 十七、紧急联系

- **运维团队**: [联系方式]
- **数据库管理员**: [联系方式]
- **域名服务商**: [联系方式]

---

**文档版本**: 2.1.0  
**最后更新**: 2026-11-26  
**维护者**: Development Team

# AI 获客系统运维交接

> 面向接手 promo（金卢比自推广）与 growth（AI 智能获客引流系统）的工程师。
> **核对基线**：2026-12-16 23:30–23:50 在 `root@www.jlbtg.cn` 只读核对线上配置、进程、库表与日志；仓库侧对应当前分支与已发布版本 `db3e7b0`。标「待核实」的项在仓库与服务器上均无权威依据，勿当既定事实执行。

## 1. 架构总览

| 维度 | promo（放单/推广主系统） | growth（AI 获客引流） |
|---|---|---|
| 仓库 | `/Users/sunkai/Documents/projects/金卢比自推广` | `/Users/sunkai/Documents/projects/AI智能获客引流系统` |
| 栈 | Node 22 + Express + Knex + MySQL | Python 3.11 + FastAPI + SQLAlchemy + Alembic |
| 进程 | PM2 `promo-api`（fork 单实例，:3000） | systemd `ai-growth`（uvicorn，127.0.0.1:3100） |
| 入口 | `https://www.jlbtg.cn/api/`、`/admin/`、`/manager/`、`/user/` | `https://www.jlbtg.cn/growth-api/` |
| 库 | RDS 库 `promo_hub`（账号 promo 专用） | 同实例另一库 `growth_db`（账号 growth 专用） |
| 发布 | GitHub Actions `deploy.yml` → OSS → `deploy-remote.sh` | 手工 rsync 到 `releases/` + 切 `current` + 重启 |

**数据归属**

- **promo 是用户、订单、资金、结算、分佣的唯一事实源**，这些表只存在于 promo 库。
- growth 持有：渠道归因与同意凭证（`leads`）、会话与问答（`conversations`/`messages`/`ai_traces`/`human_tasks`）、AI 答疑知识库（`kb_entries`/`kb_versions`/`kb_version_entries`）、从 promo 拉来的事件事实（`inbound_events`）、游标（`pull_cursors`）、待推队列（`outbox_events`）。
- growth **不持有**用户账号、订单、金额、佣金、手机号明文，也**不持有手机号哈希密钥**（哈希由 promo 算好随响应回传）。
- `lead_source` 只归"渠道/活动"，`orders.sharerId` 只归"人"（分佣域），两者互不写入。

**共享与不共享**

| 共享 | 不共享 |
|---|---|
| 同一台 ECS、同一个 Nginx 443、同一域名 | 库与库账号（`promo_hub` vs `growth_db`） |
| 同一 RDS 实例（不同库、不同账号） | 进程与发布流水线 |
| `/internal/v1/*` 契约与双向配对密钥（`INTERNAL_KEYS` / `GROWTH_INTERNAL_KEYS`，互不复用） | 其余密钥（JWT/PII/短信 AK/DashScope 均单侧持有） |
| `normalizePhone` 口径与哈希算法 | 日志（PM2 日志 vs journald） |

```mermaid
flowchart LR
  DY[抖音/小红书/贴吧] --> NX[Nginx 443]
  NX --> P["growth /p/{campaignId} 留资页"]
  P -->|"POST /internal/v1/leads（HMAC）"| INT["promo /internal/v1/*（仅回环）"]
  INT --> PDB[(promo_hub)]
  PDB --> OTB[(event_outbox)]
  EV["growth scripts.pull_events（每分钟）"] -->|"GET /internal/v1/events"| INT
  EV --> GDB[(growth_db)]
  CHAT["growth /api/chat/messages"] --> GDB
  API[promo /api/*] --> PDB
```

## 2. 部署拓扑
### 2.1 目录（已核对）

```
/www/wwwroot/promo-hub/
├── current -> releases/20261216_221851_8b3ff86
├── releases/<ts>_<sha>/{api,admin,manager,user,shared}
├── incoming/                 # CI 产物暂存，永远不是线上目录
├── deploy/{deploy-remote.sh,db-backup.sh}
├── backups/{db,pre-deploy-<ts>}
└── data/uploads/             # 持久上传目录，不随发布切换

/www/wwwroot/ai-growth/
├── current -> releases/20261216_232931_db3e7b0
├── releases/<ts>_<sha>/{app,alembic,scripts,tests,venv,requirements.txt}
│   └── .env -> ../../shared/.env
└── shared/
    ├── .env                   # 600 root:root，唯一真实 env
    └── kb_export/kb_v1.json   # 知识库发布后自动导出的种子（权威件，不随发布回滚）
```
### 2.2 端口与进程

| 端口 | 监听 | 进程 |
|---|---|---|
| 443 / 80 | 0.0.0.0 | nginx |
| 3000 | `*` | PM2 `promo-api`（fork 单实例，`--max-memory-restart 600M`） |
| 3100 | **仅 127.0.0.1** | uvicorn（systemd `ai-growth`） |
| 6379 | 仅 127.0.0.1/::1 | 本机 `redis-server`（promo 使用） |

PM2 里还有无关的 `muzuo-api` / `mzmx-web`（:8080），不要误操作。
### 2.3 systemd（growth，已核对）

```ini
# ai-growth.service
WorkingDirectory=/www/wwwroot/ai-growth/current
EnvironmentFile=/www/wwwroot/ai-growth/current/.env
ExecStart=/www/wwwroot/ai-growth/current/venv/bin/uvicorn app.main:app \
  --host 127.0.0.1 --port 3100 --proxy-headers --forwarded-allow-ips 127.0.0.1 \
  --root-path ${ROOT_PATH}
Restart=always
RestartSec=3

# ai-growth-events.service（oneshot）
WorkingDirectory=/www/wwwroot/ai-growth/current
EnvironmentFile=/www/wwwroot/ai-growth/shared/.env
ExecStart=/www/wwwroot/ai-growth/current/venv/bin/python -m scripts.pull_events --once

# ai-growth-events.timer：OnBootSec=90s，OnUnitActiveSec=60s
```

- `ROOT_PATH=/growth-api`，故日志中访问路径带 `/growth-api` 前缀是正常的。
- `venv` 在 **release 目录内**（约 99M），切 `current` 即同时切代码、依赖与 `.env` 软链。
- 两个 service 与 timer 均 `enabled`，timer 当前 active(waiting)，每 60s 拉取一次。
### 2.4 Nginx 关键 location（`/etc/nginx/conf.d/promo-hub.conf`，已核对）

```nginx
# 纵深防御第一层：internal 公网一律 404
location ^~ /api/internal/ { return 404; }
location ^~ /internal/     { return 404; }

# growth：剥掉 /growth-api 前缀（proxy_pass 结尾的 / 是关键）
# 纵深防御：growth 的 internal 也绝不公网可达（promo 直连 127.0.0.1:3100）
location ^~ /growth-api/internal/ { return 404; }
location /growth-api/ {
    client_max_body_size 2m;
    proxy_pass http://127.0.0.1:3100/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_connect_timeout 10s;
    proxy_read_timeout 60s;
}
location /api/ { proxy_pass http://127.0.0.1:3000/; ... }
```

- 两个尾斜杠 = 前缀被剥掉，应用内路由是 `/health`、`/p/{id}`；去掉 `proxy_pass` 结尾的 `/` 会整站 404。
- `/internal` 第二、三层防线在应用内：`loopbackOnly`（回环来源**且**不带任何反代头）+ HMAC 验签；promo 未注册 `/api/internal` 别名。
### 2.5 发布方式

**promo（自动化，事实源 `DEPLOY.md`）**：push main → 质量门 → 构建四端 → OSS → `deploy-remote.sh` 组装 release → 继承校验 `.env` → 迁移前快照 → `knex migrate:latest` → canary 探活 → 原子切 `current` → 启动探活 → 静态验收 → `pm2 save`、保留 5 个 release。

**growth（手工）**：仓库与服务器上**都没有部署脚本**（已核对 `/root`、`/www/wwwroot/ai-growth`、`/usr/local/bin`）。从目录结构（`<ts>_<sha>`、部分属主 `501:games`、每 release 自带 venv）反推的顺序：rsync → 建/更新 venv 并 `pip install -r requirements.txt`、`pip install -e . --no-deps` → `ln -sfn ../../shared/.env .env` → `alembic upgrade head` → `ln -sfn releases/<新> current.new && mv -Tf current.new current` → `systemctl restart ai-growth`。

> rsync 参数、venv 复用方式**待核实**。建议固化为 `deploy-growth.sh`，否则每次发布靠手抄。

## 3. 密钥清单（只写变量名，不写值）
### 3.1 promo：`/www/wwwroot/promo-hub/current/api/.env`（600 root:root，随发布继承，不进 GitHub Secrets）

| 变量 | 用途 | 轮换影响 |
|---|---|---|
| `JWT_SECRET` | 签发/校验 access token | 全部登录态立即失效（含管理员），需重登；不影响数据 |
| `INTERNAL_KEYS` | `{"keyId":"secret"}`，与 growth 配对 | 支持双 key 并存，旧 key 保留 14 天；两侧必须同步，否则 growth 全链路 401 |
| `INTERNAL_PHONE_HASH_KEY` | 手机号 HMAC 密钥（32 字节 base64） | **不可逆**：换 key 后历史 `users.phoneHash`、`lead_source.phoneHash` 全部失配，回填/去重/召回失效 |
| `INTERNAL_PHONE_HASH_KEY_ID` | 哈希版本号（默认 `h1`） | 必须与上一条同步升版；改规范化规则也要升版 |
| `LEAD_PII_KEY_V1` | AES-256-GCM 加密 `phoneEnc` | **不可逆**：丢失/误换 = 历史密文永久解不开 |
| `ALIBABA_CLOUD_ACCESS_KEY_ID` / `_SECRET` | 阿里云短信/OCR | 泄露=可被刷短信；轮换后需重启 |
| `ALIBABA_CLOUD_SMS_SIGN_NAME` / `_TEMPLATE_CODE` | 短信签名/模板 | 配错 → 发送失败（6201） |
| `REDIS_PASSWORD` | 本机 Redis | 改错 → 静默降级进程内存（见 §9.4） |
| `DB_PASSWORD` | RDS promo 库 | 改错 → `/api/health` 503，站点全挂 |
| `GROWTH_INTERNAL_KEYS` | `{"promo-2026a":"..."}`，promo → growth 知识库维护 | 与 growth 侧不同步 → 管理端知识库页 503；不影响留资/答疑 |
| `GROWTH_INTERNAL_BASE_URL` | growth 内部地址（默认 `http://127.0.0.1:3100`） | 改了必须重启 promo-api；不能写公网域名 |
### 3.2 growth：`/www/wwwroot/ai-growth/shared/.env`（600 root:root，release 内为软链）

| 变量 | 用途 | 轮换影响 |
|---|---|---|
| `PROMO_INTERNAL_KEYS` | `{"growth-2026a":"..."}`，须与 promo 有交集 | 不同步则留资 503、事件拉取持续失败、游标卡住 |
| `PROMO_INTERNAL_KEY_ID` | 指定 keyId（当前为空 = 取第一个） | 多 key 期间建议显式指定 |
| `GROWTH_INTERNAL_KEYS` | `{"promo-2026a":"..."}`，校验 promo → growth 的入站调用 | 与 promo 侧不同步 → 管理端保存/发布 503；答疑继续用旧版本，不影响留资 |
| `GROWTH_INTERNAL_API_ENABLED` / `GROWTH_INTERNAL_LOOPBACK_ONLY` | 入站开关 / 回环守卫（默认 true） | 关掉即知识库维护入口不可用；回环守卫不建议关 |
| `LEAD_PARAM_SIGNING_KEY` | 留资链接 `ch` 签名 | 轮换后历史链接 `sig` 全失效：`warn` 下仅记 `invalid`；`enforce` 下渠道降级 `unknown`，**归因丢失** |
| `DASHSCOPE_API_KEY` | 通义千问 | 缺失 → AI 演示模式；泄露 → 费用风险 |
| `GROWTH_DB_URL` | growth 库连接串（含密码） | 改错 → `/growth-api/health` 503 |
| `WECOM_TOKEN` / `WECOM_AES_KEY` / `WECOM_KF_SECRET` | 企微回调（当前未配置） | 认证接入后才需要 |
| —— | growth **不持有** `INTERNAL_PHONE_HASH_KEY`，也不做本地哈希 | 刻意设计，不要"补上" |

> **不可逆清单**：`INTERNAL_PHONE_HASH_KEY`、`LEAD_PII_KEY_V1`、`LEAD_PARAM_SIGNING_KEY` 误改/丢失后历史数据无法自愈。三者只允许"升版 + 双写 + 回填"式轮换，禁止直接覆盖。
>
> 两个 env 都不在 GitHub Secrets 中，发布只继承不覆盖；`--rollback` 也用回滚前正在使用的 `.env`，不会把密钥带回历史值。

## 4. 日常运维命令
### 4.1 状态、版本与日志

```bash
pm2 list
systemctl status ai-growth --no-pager
systemctl status ai-growth-events.timer --no-pager
ss -tlnp | grep -E ':(3000|3100|6379)'
readlink -f /www/wwwroot/promo-hub/current
readlink -f /www/wwwroot/ai-growth/current
bash /www/wwwroot/promo-hub/deploy/deploy-remote.sh --list

pm2 logs promo-api --lines 200
tail -n 200 /root/.pm2/logs/promo-api-error.log
journalctl -u ai-growth -n 200 --no-pager
journalctl -u ai-growth-events -n 50 --no-pager
tail -n 200 /var/log/nginx/error.log
```
### 4.2 重启与健康检查

```bash
pm2 restart promo-api          # 影响所有登录态与在途请求
systemctl restart ai-growth    # 改 shared/.env 后必须重启（settings 有 lru_cache）

curl -s http://127.0.0.1:3000/api/health | python3 -m json.tool
curl -s http://127.0.0.1:3100/health | python3 -m json.tool
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/api/health          # 期望 200
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/growth-api/health   # 期望 200
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/api/internal/v1/events  # 期望 404
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/internal/v1/events      # 期望 404
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/growth-api/internal/v1/kb/entries  # 期望 404
curl -s http://127.0.0.1:3100/health | python3 -m json.tool | grep -A4 '"ai"'         # kbVersion 应为最新发布版
```
### 4.3 事件拉取与游标

```bash
cd /www/wwwroot/ai-growth/current
set -a && . /www/wwwroot/ai-growth/shared/.env && set +a

venv/bin/python -m scripts.pull_events --status      # {"cursor": 47, "upperBound": 0}
venv/bin/python -m scripts.pull_events --once        # 与 timer 同一入口，输出统计 JSON
systemctl start ai-growth-events.service             # 或触发 systemd 单元
venv/bin/python -m scripts.pull_events --reset-cursor 0 --once   # 慎用，见 §5.5 幂等陷阱
```
### 4.4 迁移与备份

```bash
# growth 迁移（URL 取自 GROWTH_DB_URL，与运行时同库；当前 head=0007_kb_store）
cd /www/wwwroot/ai-growth/current
venv/bin/alembic current
venv/bin/alembic upgrade head

# promo 不要手工迁移：由发布流程执行（当前 head=20261216150000_lead_pii_retention_comment，batch 48）
bash /www/wwwroot/promo-hub/deploy/deploy-remote.sh --drill migrate

# promo 备份（cron 每日 03:30 自动跑）
bash /www/wwwroot/promo-hub/deploy/db-backup.sh daily
bash /www/wwwroot/promo-hub/deploy/db-backup.sh --list
bash /www/wwwroot/promo-hub/deploy/db-backup.sh --verify <file.sql.gz>
ls -lt /www/wwwroot/promo-hub/backups/db/ | head
```

> growth 目前**无备份脚本、无 cron**，仅依赖 RDS 自动备份（保留策略待核实）。这是当前最薄弱的一环。

## 5. 故障排查手册
### 5.1 `/growth-api/` 502

```bash
ss -tlnp | grep 3100
systemctl status ai-growth --no-pager
journalctl -u ai-growth -n 100 --no-pager
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/health/live
```

**原因**：uvicorn 未启动/启动即崩（`.env` 解析失败、`GROWTH_DB_URL` 不可达、依赖缺失）、端口被占、`current` 指向缺 venv 的 release。
**处置**：先看 journal traceback；env/依赖问题修好后重启；release 问题按 §6.2 切回上一个。
### 5.2 AI 回复变成「演示模式」

```bash
curl -s http://127.0.0.1:3100/health | python3 -m json.tool | grep -A6 '"ai"'
grep -E '^(LLM_ENABLED|DASHSCOPE_API_KEY|LLM_MODEL)=' /www/wwwroot/ai-growth/shared/.env
journalctl -u ai-growth -n 50 --no-pager | grep -E 'mode=demo|llm'
```

**判定**：`ai.mode=demo` 只可能来自 `LLM_ENABLED!=true` 或 `DASHSCOPE_API_KEY` 为空（`model` 为空即 `llm_ready=false`）。
**处置**：补齐 env → 重启（不重启不生效）。配置正常但日志有 `llm_error` 时，按上游超时/5xx 处理，兜底会转人工，不影响留资。
### 5.3 线索一直 `unmatched`

```bash
set -a; . /www/wwwroot/promo-hub/current/api/.env; set +a
MYSQL_PWD="$DB_PASSWORD" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" "$DB_NAME" -e "
  SELECT seq, eventType, JSON_KEYS(payload) FROM event_outbox ORDER BY seq DESC LIMIT 10;"
journalctl -u ai-growth-events -n 50 --no-pager | grep '无匹配线索'
```

**已核实的真实案例（2026-12-16）**：45 条 `order.first_approved` 的 payload 只有 `orderId/productId/approvedAt`，**没有 `userId`**，growth 无法映射到任何线索，全部 `unmatched`。这批事件产生于 13:32，早于补键提交 `e31d62d`（19:27）/发布（19:31）；之后的新事件才带 `phoneHash`（`user.registered`，seq=47）。
**处置**：等 promo 侧后续事件带关联键；历史 45 条**无法**靠重置游标回填（见 §5.5 幂等陷阱），需一次性回填脚本（未实现）。
### 5.4 看板转化率为 0

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/api/admin/lead-roi/summary   # 未登录应 401
set -a; . /www/wwwroot/promo-hub/current/api/.env; set +a
MYSQL_PWD="$DB_PASSWORD" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" "$DB_NAME" -e "
  SELECT COUNT(*) total, SUM(promoUserId IS NOT NULL) registered,
         SUM(consentRevokedAt IS NOT NULL) revoked FROM lead_source;"
```

**原因**：① 确实还没有留资（当前 `lead_source`、`leads` 均为 0 行，系统刚上线，属正常）；② 事件没回填注册（`promoUserId` 为空，见 §5.3）；③ 时间区间（默认近 30 天，北京时间自然日）把数据排除；④ 已撤回行不计入有效留资、只单列 `revoked`。
**注意**：注册数按 `promoUserId` 非空计数，不按 `status`。
### 5.5 事件不推进 / 游标卡住

```bash
systemctl status ai-growth-events.timer --no-pager
journalctl -u ai-growth-events --since "30 min ago" --no-pager | grep -E '拉取失败|cursor=|error'
cd /www/wwwroot/ai-growth/current && venv/bin/python -m scripts.pull_events --status
```

**判定**：`fetched=0, stored=0, error=""` 且 `cursor` 不变**是正常的**（promo 没新事件，当前 cursor=47 即此状态）。真卡住表现为 `error` 非空或 journal 持续 `拉取失败`（HMAC 401/超时/5xx），此时游标**按设计不前移**，下次从原位重来，不丢事件。
**处置**：先修 promo（`pm2 list`、`/api/health`、两侧 `INTERNAL_KEYS` 是否一致），再等下一分钟自动恢复或手动 `systemctl start ai-growth-events.service`。

> **幂等陷阱（重要）**：`inbound_events` 以 `promo_seq` 为主键，重复 seq 只 `duplicates++` 并**跳过回填逻辑**。因此 `--reset-cursor 0` 只能补"当初没拉到"的事件，**不能**对已入库事件重新回填；修 §5.3 历史数据必须删对应行或写专门脚本。
### 5.6 公网能访问 `/internal`

```bash
grep -n -E 'location .*internal|growth-api' /etc/nginx/conf.d/promo-hub.conf
nginx -t
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/api/internal/v1/events
```

**原因**：新增了会剥前缀的 `/api/` 或 `/growth-api/` 代理却没加 `^~ /api/internal/`、`^~ /growth-api/internal/` 挡板；或给 internal 注册了别名。
**处置**：恢复三条 `^~` 404 location（位于正则 location 之前）→ `nginx -t && nginx -s reload`。应用层还有 promo `loopbackOnly` / growth 回环守卫 + HMAC，多层都要在，不可只依赖 Nginx。
### 5.7 留资报「系统繁忙，请稍后重试」（503 / 6504）

```bash
pm2 list | grep promo-api
curl -s http://127.0.0.1:3000/api/health | python3 -m json.tool
journalctl -u ai-growth -n 100 --no-pager | grep -E '\[lead\]|promo 调用失败'
pm2 logs promo-api --lines 100 | grep -E 'internal|6001|6002|6003|6004'
```

**原因**：promo 挂了/DB 不可达；HMAC 401（6001~6004：密钥不一致、时间偏差 >300s、nonce 重放）；body 超 1MB。
**处置**：先恢复 promo；密钥不一致按 §3 双 key 并存方式修。这是**快速失败**设计：promo 不可用时 growth 不落半条线索（没有哈希的线索无法去重与回流）。
### 5.8 短信发不出

**先看现状**：当前留资页只有「手机号 + 同意勾选」，**没有验证码流程**，前端不会调用 `sms/send`。若"用户收不到验证码"发生在留资页，属于需求未上线，不是故障；短信能力目前只在 promo 登录验证码与 `POST /internal/v1/sms/send` 接口层。

```bash
grep -E '^(ALIBABA_CLOUD_ACCESS_KEY_ID|ALIBABA_CLOUD_SMS_SIGN_NAME|ALIBABA_CLOUD_SMS_TEMPLATE_CODE)=' \
  /www/wwwroot/promo-hub/current/api/.env
redis-cli ping
redis-cli --scan --pattern 'sms:code:int:*' | head
pm2 logs promo-api --lines 100 | grep -E '短信|sms|6201'
```

**原因**：AK/签名/模板配错（6201）；频控（号码 1/min、5/天；IP 20/天）触发 429；Redis 不可用；`scene` 不在白名单（6006）。
**处置**：签名模板只能改配置后重启；频控等窗口恢复；Redis 见 §9.4。
### 5.9 部署后页面 500

```bash
journalctl -u ai-growth -n 150 --no-pager | tail -50
readlink -f /www/wwwroot/ai-growth/current
ls -la /www/wwwroot/ai-growth/current/.env
/www/wwwroot/ai-growth/current/venv/bin/python -c "import fastapi, starlette; print(fastapi.__version__, starlette.__version__)"
```

**原因**：依赖版本漂移（曾因 starlette 1.x 的 `TemplateResponse` 签名变更整页 500）；`.env` 软链断掉；新 release 缺 venv 或未 `pip install -e .`；模板/静态目录没随 rsync 带上。
**处置**：先按 §6.2 回滚恢复服务，再离线复现。升级必须"生产 venv `pip freeze` 取基准 → 同步改 `pyproject.toml` 与 `requirements.txt` → 再升本地"。
### 5.10 AI 回答被拦 / 大量转人工

```bash
cd /www/wwwroot/ai-growth/current && venv/bin/python - <<'PY'
from sqlalchemy import text
from app.db.session import get_session_factory
s = get_session_factory()()
print(s.execute(text("select guard_stage, blocked_reason, count(*) from ai_traces group by 1,2 order by 3 desc limit 20")).fetchall())
s.close()
PY
journalctl -u ai-growth -n 100 --no-pager | grep '\[ai\]' | tail -20
```

**判定**：`input:commission`（佣金/费用/到账等）拦截是**设计行为**，绝不承诺收益；`output_invalid` 多为知识库缺数字依据或模型越界；`llm_error` 才是上游问题。
**处置**：越界处理先看 `blocked_reason`。知识库口径走 promo 管理端「营销与拉新 → AI 答疑知识库」修改并点发布（见 §5.11），**不要**放宽 `ai_guard` 黑名单；`llm_error` 查 DashScope 配额与网络。

### 5.11 知识库维护（管理端改一条 → 发布 → 自动导出种子）

**入口**：`https://www.jlbtg.cn/admin/` → 营销与拉新 → **AI 答疑知识库**（仅 admin 可见/可操作）。
页面三件事：编辑条目（保存只改草稿）、启用/停用、点「发布当前草稿」；版本历史可查看每个快照。

**发布成功后会发生什么**（`kb_store.publish` → `app/services/kb_export.py`）：

| 落点 | 用途 | 回滚影响 |
|---|---|---|
| `/www/wwwroot/ai-growth/shared/kb_export/kb_v1.json` | 导出权威件，固定落 shared | 不受影响（不在 release 目录） |
| `/www/wwwroot/ai-growth/current/app/knowledge/kb_v1.json` | 仓库内「可查阅窗口」，同一份字节 | 随 release 切换回到当时种子；线上答疑不读它，无影响 |

- 两个文件**逐字节一致**，只导出启用条目（条目数 = `/health` 的 `kbEntries`）。
- 文件顶部 `meta` 明确写着「自动生成，请勿手改」，`meta.kbVersion` 等于本次发布版本。
- **导出失败只记 growth 日志（`[kb] 发布后导出失败`），不影响发布本身**；线上答疑照常用新快照。
- 同一版本重复导出字节一致（条目按发布位置、字段顺序固定，`exportedAt` 取发布快照时间）。

**发布后的验证**：

```bash
# 1) 版本已切换（kbVersion = 刚发布的版本）
curl -s http://127.0.0.1:3100/health | python3 -m json.tool | grep -A4 '"ai"'

# 2) 导出文件已自动更新，且与 health 版本一致
grep -E '"(version|kbVersion|exportedAt)"' /www/wwwroot/ai-growth/shared/kb_export/kb_v1.json | head -5
cmp /www/wwwroot/ai-growth/shared/kb_export/kb_v1.json \
    /www/wwwroot/ai-growth/current/app/knowledge/kb_v1.json && echo 两处导出一致
journalctl -u ai-growth -n 50 --no-pager | grep '\[kb\]'

# 3) 手动补导（仅在导出失败或需要重写窗口时用；默认最新已发布版本）
cd /www/wwwroot/ai-growth/current
set -a; . /www/wwwroot/ai-growth/shared/.env; set +a
venv/bin/python -m scripts.export_kb                 # 同时写 shared 与仓库窗口
venv/bin/python -m scripts.export_kb --no-seed       # 只写 shared
venv/bin/python -m scripts.export_kb --version kb-2026-12-17.3 --stdout | head

# 4) 库里能看到版本与快照
cd /www/wwwroot/ai-growth/current && venv/bin/python - <<'PY'
from sqlalchemy import text
from app.db.session import get_session_factory
s = get_session_factory()()
print(s.execute(text("select version, entry_count, published_by, published_at from kb_versions order by published_at desc limit 3")).fetchall())
print(s.execute(text("select version, entry_id, enabled, left(body,40) from kb_version_entries where version=(select version from kb_versions order by published_at desc limit 1) limit 5")).fetchall())
s.close()
PY

# 5) 落地页对话按新内容回答：问一条刚改过的问题，检查 ai_traces.kb_version
curl -s -X POST https://www.jlbtg.cn/growth-api/api/chat/messages \
  -H 'Content-Type: application/json' -d '{"message":"怎么交单"}' | python3 -m json.tool
```

**用户自查路径**：只看 `app/knowledge/kb_v1.json`（服务器上是
`/www/wwwroot/ai-growth/current/app/knowledge/kb_v1.json`，仓库里是同名文件）：
- `meta.kbVersion` 应与 `/growth-api/health` 的 `checks.ai.kbVersion` 一致；
- 发现和预期不符 → 报给维护者（先看 `journalctl -u ai-growth | grep '\[kb\]'` 与 §5.11 的手动补导），
  **不要直接改这个 JSON**，手改既不生效也会被下一次导出覆盖。

**追溯某天的回答基于哪一版**：

```sql
-- 某天每条回答的版本分布
SELECT DATE(created_at) d, kb_version, COUNT(*) c
  FROM ai_traces WHERE created_at >= '2026-12-17'
 GROUP BY d, kb_version ORDER BY d, c DESC;
-- 某版本的全量口径（不可变快照）
SELECT entry_id, enabled, title, body FROM kb_version_entries
 WHERE version='kb-2026-12-17.2' ORDER BY position;
```

**规则与边界**：

- 保存**不影响**线上；只有「发布」才生效，发布后**无需重启、无需发版**。
- 佣金/分成/单价、结算周期/到账时效、产能与收益承诺、金额比例、费用垫资、拉人返利、
  外部链接与联系方式，以及「交单前可随时撤回」「收单前可随时撤回」这类错误口径，保存/发布都会被 **400 硬拦**
  （`data.errors` 给逐条原因）；不要试图改 `ai_guard` 绕过。
- 版本快照**只增不改**：要回退口径就再发布一版，不能改历史版本。
- `kb_v1.json` 是**发布后自动导出的种子 + 可查阅窗口**（`meta` 里写着「自动生成，请勿手改」），
  线上答疑只读数据库快照、不读它；手改既不生效，也会被下一次导出覆盖。
  需要重建时用 `venv/bin/python -m scripts.export_kb`，不要手工编辑。
- 密钥：promo `GROWTH_INTERNAL_KEYS` 与 growth `GROWTH_INTERNAL_KEYS` 必须一致且
  **不复用** `INTERNAL_KEYS`；两侧不同步时管理端 503，但答疑继续用旧版本，不影响留资。
- 公网必须 404：`curl -o /dev/null -w '%{http_code}' https://www.jlbtg.cn/growth-api/internal/v1/kb/entries`
  期望 `404`。

## 6. 回滚
### 6.1 promo

```bash
cd /www/wwwroot/promo-hub
bash deploy/deploy-remote.sh --list                 # 含 [previous]
bash deploy/deploy-remote.sh --rollback             # 回到 .previous
bash deploy/deploy-remote.sh --rollback <release>   # 回到指定版本
```

脚本内含 ready 探活与静态验收。**配置与密钥不回退**（用回滚前正在使用的 `.env` 覆盖目标 release）；**数据库不回滚**。
### 6.2 growth

```bash
cd /www/wwwroot/ai-growth
ls -lt releases | head
ln -sfn releases/<上一个> current.new
mv -Tf current.new current          # 原子替换，不要用 ln -sfn 直接覆盖
systemctl restart ai-growth
curl -s -o /dev/null -w '%{http_code}\n' https://www.jlbtg.cn/growth-api/health
```

`current` 同时决定代码、venv 与 `.env` 软链，一次切换三样同时回退。
### 6.3 迁移只能前进

- promo 的 `migrate:down` 是显式报错的桩（"资金类迁移不可回滚，请从当日 pre-migrate 快照恢复"）；growth 的迁移也只有 `up`。
- 约定：迁移只做**加列、加表、加索引、可空默认值**，旧代码必须能在新结构上跑；要"停用"用**配置开关**关读写，保留列与数据，不删不 down。
- 真要撤销只能恢复快照（promo）：

```bash
ls -lt /www/wwwroot/promo-hub/backups/db/pre-migrate-*.sql.gz | head
pm2 stop promo-api
gunzip -c /www/wwwroot/promo-hub/backups/db/pre-migrate-<ts>_<sha>.sql.gz | \
  MYSQL_PWD="$DB_PASSWORD" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" "$DB_NAME"
pm2 start promo-api && curl -s http://127.0.0.1:3000/api/health
```

growth 库没有独立快照，只能依赖 RDS 备份（保留策略待核实）。

## 7. 数据保留与清理

三条清理规则的执行体是 `apps/api/scripts/lead-pii-cleanup.ts`（随发布落到
`/www/wwwroot/promo-hub/current/api/scripts/`），由**系统 cron** 每日调用。三条规则只认
`createdAt` 这一个时钟——`expireAt` 仅作展示/提示，不参与判定（历史行可能有缺失或口径漂移，
两套时钟会互相打架）：

| 规则 | 命中条件 | 动作 |
|---|---|---|
| 1 已注册 | `promoUserId` 非空 | 清空 `phoneEnc`，**保留** `phoneHash`/`phoneTail`（hash 是账号侧去重锚点，随账号生命周期） |
| 2 未注册超期 | `createdAt < now-180d` 且 `promoUserId IS NULL` 且未撤回 | **整行删除**，连 hash 都不留 |
| 3 已撤回 | `consentRevokedAt` 非空 | 清空 `phoneEnc`/`phoneHash`/`phoneTail`/`consentIp`/`consentUserAgent`，保留 `leadId` + revoked 骨架行，不复活 |

除每日兜底外，**注册路径当次即清**：`backfillLeadRegistered`（注册/登录都会调）那条 UPDATE
里直接 `phoneEnc = NULL`，失败只告警不影响登录；`upsertLead` 命中已注册号码时也不再写密文。
已注册行的历史残留密文由规则 1 在当日清理中收口。

调度与执行：

```bash
# /etc/cron.d/promo-lead-pii-cleanup（每日 04:30，与 03:30 的 promo-db-backup 错开）
30 4 * * * root cd /www/wwwroot/promo-hub/current/api && ./node_modules/.bin/tsx scripts/lead-pii-cleanup.ts >> /var/log/promo-lead-pii-cleanup.log 2>&1
```

```bash
cd /www/wwwroot/promo-hub/current/api
./node_modules/.bin/tsx scripts/lead-pii-cleanup.ts            # 手动跑一次（同日已成功会跳过）
./node_modules/.bin/tsx scripts/lead-pii-cleanup.ts --check    # 只评估告警，不清理
./node_modules/.bin/tsx scripts/lead-pii-cleanup.ts --rerun    # 同日强制重跑（计数清零，不重复累加）
./node_modules/.bin/tsx scripts/lead-pii-cleanup.ts --force    # 跳过 Redis 锁，仅人工确认无并发时用
```

- **防重入**：Redis `SETNX`（key `promo:lead_pii_cleanup:lock:<YYYY-MM-DD>`，TTL 6 小时），
  拿不到锁直接退出并记 `未抢到锁`；Redis 不可用时默认不清理（退出码 2），不静默跳过。
- **分批**：单批 500 行，单次最多 40 批（≈20000 行）后主动停手，剩余留给下一次，日志会打印
  `已触达安全上限`。首次上线存量很大时按天收敛即可，不必调大上限。
- **运行记录**：每次运行写一行 `lead_pii_cleanup_run`（`runDate` 唯一）：`scanned` 是命中规则
  并被处理的行数，`encryptedCleared` 是清空 `phoneEnc` 的行数，`rowsDeleted` 是整行删除数，
  另有 `status`/`errorSample`/`startedAt`/`finishedAt`。`errorSample` 只留错误摘要，
  手机号/密文/64 位哈希写入前会被替换成 `[phone]`/`[cipher]`/`[hash]`。
- **幂等**：同日已 `done` 再跑默认跳过（不重复计数、不会误删已注册行）；`--rerun` 复用同日记录并把
  计数清零后重跑。
- **告警**：连续 2 次失败，或最近一次成功距今 > 26 小时 → 输出 `[ALERT]` 行并以**退出码 3** 结束。
  通道选「日志 + 退出码」：cron 输出重定向到 `/var/log/promo-lead-pii-cleanup.log`，
  巡检/拨测用 `grep '\[ALERT\]'` 或看退出码；本机无可靠 SMTP，不接邮件/短信。

```bash
grep '\[ALERT\]' /var/log/promo-lead-pii-cleanup.log | tail
tail -n 5 /var/log/promo-lead-pii-cleanup.log
```

```sql
SELECT runDate, scanned, encryptedCleared, rowsDeleted, status, errorSample, startedAt, finishedAt
  FROM lead_pii_cleanup_run ORDER BY runDate DESC LIMIT 7;
```

`phoneEnc` 的列注释已随迁移 `20261216150000_lead_pii_retention_comment` 落库（"已注册即刻清空 /
未注册满 180 天整行删除 / 撤回当次清空"），直接在库里 `SHOW FULL COLUMNS FROM lead_source` 可见。

| 对象 | 设计口径 | 现状（已核对） |
|---|---|---|
| `lead_source.phoneEnc` | 未注册保留至第 180 天；注册成功即刻清空；撤回当次清空 | **已实现**：注册/登录回写当次 `phoneEnc = NULL`（`backfillLeadRegistered`）；每日 cron 跑规则 1 兜底存量；撤回仍当次清空 `phoneEnc/phoneHash/phoneTail/consentIp/UA` |
| 未注册 `lead_source` 整行 | 第 180 天整行删除（连 hash 不留） | **已实现**：规则 2（`createdAt < now-180d` 且 `promoUserId IS NULL` 且未撤回），单批 500 行、单次上限 40 批 |
| `lead_pii_cleanup_run` | 每次清理一行、`runDate` 日级幂等 | **已在用**：每次运行写 `scanned`/`encryptedCleared`/`rowsDeleted`/`status`/`errorSample`/时间戳 |
| `lead_pii_access_log` | 每次解密追加 | 表已建、0 行（解密入口未实现） |
| `event_outbox` | 契约写"保留 180 天" | **无清理实现**，46 行，只增不改 |
| `inbound_events` | **只增不改**，`promo_seq` 主键幂等 | 46 行，无删除逻辑 |
| `ai_traces` / `messages` / `conversations` | 追溯与运营接手用 | **无保留期/清理策略**；`ai_traces` 存打码后问题 |
| promo 备份文件 | pre-migrate 10 份、daily 14 份、pre-deploy 5 份 | 已核对 31 个文件，cron 03:30 跑 `daily` |
| growth 备份文件 | —— | **无脚本、无 cron**，依赖 RDS 自动备份（待核实） |

> **结论**：`lead_source` 侧的"180 天"承诺已由代码兑现（三条规则 + 注册即清 + 日跑 cron + 运行记录 + 告警）。
> 仍未兑现的是 `event_outbox`（契约写 180 天、无清理），见 §9.6。


## 8. 监控与指标
### 8.1 健康检查字段

| 端点 | 关键字段 |
|---|---|
| `/api/health` | `ready`（DB 可用且会话时区 +08:00，否则 503）、`degraded`（Redis/服务器时区软失败仍 200）、`checks.db.{ok,latencyMs}`、`checks.redis.{ok,latencyMs}`（false = 已降级进程内存）、`checks.timezone.*`（`clockAligned=false` 立即查） |
| `/growth-api/health` | `ready`/`degraded`（DB 不可用 `code=6503`）、`checks.db.ok`、`checks.wecom.{configured,mode}`（当前 false/none）、`checks.promo.configured`、`checks.ai.{mode,enabled,model,kbVersion,kbEntries}`（`kbVersion` = 最新**已发布**版本，随管理端发布变化；`kbEntries` 为启用条目数） |

两个 `/health/live` 只证明进程能响应、**不碰数据库**，适合做存活探针。
### 8.2 应关注的指标

| 指标 | 取数 | 异常信号 |
|---|---|---|
| 事件拉取失败 | journal `ai-growth-events` 的 `error` / `拉取失败` | 连续多分钟失败 → HMAC 或 promo 故障 |
| 游标停滞 | `pull_events --status` 对比 promo `MAX(seq)` | 差距扩大（排除无事件） |
| 留资成功率 | `lead_source` 行数 vs growth `leads` 行数 | 长期为 0 或比例突变 |
| 线索匹配率 | `select count(*) from leads where registered_at is not null` | 长期 0 → §5.3 |
| AI 拦截率 | `ai_traces.guard_stage in ('input_blocked','output_invalid')` 占比 | 突然接近 100% → 规则/知识库误伤 |
| 知识库版本 | `/growth-api/health` 的 `checks.ai.kbVersion`；`kb_versions` 最近一行；`shared/kb_export/kb_v1.json` 的 `meta.kbVersion` | 发布后未变化 → 看 growth 日志 `[kb]` / 管理端是否 503；导出文件版本落后 → 按 §5.11 手动补导 |
| 转人工率 | `ai_traces.handoff`、`human_tasks.status='pending'` 积压 | 积压持续增长 = 无人接手 |
| 转化率 | `GET /api/admin/lead-roi/summary`（admin/manager） | 与 `promoUserId` 计数交叉验证 |
| 可用性 | 两个 health 的状态码 | 502/503 告警 |
### 8.3 日志里禁止出现的敏感项

手机号明文（应为 `138****8000`）、`v1:` 开头的密文、64 位哈希原值、HMAC 签名与 nonce 原值、短信验证码、access/refresh token、密码、请求体原文、完整客户端 IP（应为 `1.2.3.***`）。

两侧都实现了写日志前脱敏（promo `utils/logRedaction.ts`；growth `app/core/logging.py`，9 类规则）。若日志出现上述任一项，按**安全事件**处理，不要复制到工单或聊天。

## 9. 二期待办与已知缺口
### 9.1 渠道签名 `warn` → `enforce`

当前 `LEAD_PARAM_SIGN_MODE=warn`（已核对）。切换前：① 在 `warn` 下观察**至少一个完整周期**，统计 `leads.sign_status in ('invalid','missing')` 的量级与来源；② 用 `cd /www/wwwroot/ai-growth/current && venv/bin/python -m scripts.sign_url --campaign <id> --ch <channel>` 重签并替换全部历史物料；③ 改 `shared/.env` 为 `enforce` 后 `systemctl restart ai-growth`；④ 观察 `leads.channel='unknown'` 占比，异常则改回 `warn` 重启（无需回滚代码）。

前置条件：历史物料已全部替换、`missing` 比例接近 0。否则切换当天会有一批渠道被降级 `unknown`，归因直接丢失。
### 9.2 企微 `kf` 接入

`WECOM_MODE=none`，回调路由已就位但返回 503。**必须等企业认证**，之后固定顺序不可颠倒：企业认证 → 开通微信客服并建客服账号 → 取 kf 专属 `token`/`EncodingAESKey` → 可信域名校验（`WW_verify_xxx.txt` 需手工加 Nginx exact location）→ 可信 IP 白名单（服务器出口 IP）→ 配置回调 `https://www.jlbtg.cn/growth-api/wecom/callback/kf` → 联调 `sync_msg`（先落库后处理，消息有服务端保留期）。
### 9.3 `order.first_approved` 尚未用真实订单验证

补关联键的提交 `e31d62d` 于 19:27 合入、19:31 发布；库里 45 条首单事件全部产生于 13:32，payload **没有 `userId`**；截至核对 `event_outbox` 最大 seq=47 且是 `user.registered`。即**新代码带 `userId` 的首单事件还没被真实订单触发过**。下一笔真实首单通过后需确认：

```sql
SELECT seq, eventType, JSON_KEYS(payload) FROM event_outbox
 WHERE eventType='order.first_approved' ORDER BY seq DESC LIMIT 1;
```

并确认 growth `leads.first_approved_at` 被回填。在此之前看板的"首单通过"不可信。
### 9.4 promo 的 Redis 现状（与口头描述有出入，以实测为准）

`REDIS_HOST` 在 `.env` 中**为空**（已核对），代码为空时回退 `localhost`（`env.ts`：`(source.REDIS_HOST || 'localhost')`）；本机 `127.0.0.1:6379` 确有 `redis-server`，`redis-cli ping` = `PONG`，`/api/health` 的 `checks.redis.ok=true`。**因此当前验证码/黑名单/限流计数在 Redis，不是进程内存**。

真实风险：这是**本机单点 Redis**。宕机或重启时 `CacheService` 会静默降级进程内 `Map` —— 验证码、登出黑名单、限流计数**重启即丢**；且 PM2 必须保持 **fork 单实例**（`DEPLOY.md`："鉴权降级依赖进程内存，不能开 cluster"）。建议把 `REDIS_HOST=127.0.0.1` 显式写入 `.env` 消除歧义，并给 Redis 加存活监控；扩多实例前必须先切独立 Redis。

与清理任务的关系（§7）：`lead-pii-cleanup.ts` 的防重入锁直接用同一个 Redis（`REDIS_HOST` 为空时同样回退 `localhost`，`SETNX` + 6 小时 TTL）。**它不像 `CacheService` 那样降级到进程内存**——脚本进程用完即退，内存锁毫无意义；连不上 Redis 时脚本以**退出码 2** 结束且不清理（日志 `Redis 不可用，未加锁不执行清理`），等 Redis 恢复后由下一次 cron 补跑。人工确认无并发时可加 `--force` 跳过锁，但**不要把它写进 cron**：那等于放弃防重入，两个实例并行会对同一行重复计数。若 Redis 长期不可用，宁可按天手工 `--force` 跑，也不要改造成进程内定时器。
### 9.5 `phoneEnc` 解密入口未实现

`POST /api/admin/leads/{leadId}/reveal-phone` **不存在**（仓库无路由/服务），`phoneEnc` 只写不读，`lead_pii_access_log` 0 行。实现时必须同时满足：仅 admin、必填理由（`other` 需说明）、二次确认、每次写审计、明文只显示 30 秒且不落前端存储、限流（20/时、100/天、全站 200/天）、同意版本闸门（早于"含回访用途"的版本直接拒绝）。
### 9.6 其他缺口

| 缺口 | 现状 | 建议 |
|---|---|---|
| 180 天 PII 清理 | **已实现**（§7）：`apps/api/scripts/lead-pii-cleanup.ts` + `/etc/cron.d/promo-lead-pii-cleanup`（每日 04:30） | 存量极大时关注日志里的 `已触达安全上限`，按天收敛 |
| 注册后清空 `phoneEnc` | **已实现**：`backfillLeadRegistered` 同一条 UPDATE 内置 NULL；`upsertLead` 命中已注册号码不写密文 | 存量残留由规则 1 每日兜底 |
| 历史事件回填 | 重放不重算（§5.5） | 写一次性回填脚本，按 `inbound_events` 重跑 apply |
| growth 部署脚本 | 无 | 固化为 `deploy-growth.sh`（rsync + venv + 迁移 + 切链 + 重启 + 探活 + 回滚） |
| growth release 清理 | 已 10 个，无策略 | 参照 promo 保留最近 5 个 |
| growth 库备份 | 无 | 补 mysqldump/xtrabackup 或明确 RDS 备份 SLA |
| growth 限流 | 进程内滑动窗口，单实例 | 扩多实例前换 Redis 或加 Nginx `limit_req` |
| `ai_traces`/`messages` 保留期 | 无 | 定口径并加清理（建议 ≥180 天与线索对齐） |

## 10. 责任边界

**可自动执行（有回滚、可观测）**：查看状态/日志/健康/游标/计数；手动触发一次事件拉取；`pm2 restart promo-api`；promo 发布与回滚（脚本自带探活与自动回指）；growth 切 `current` + `systemctl restart ai-growth`；手动跑一次 `db-backup.sh daily`。

**必须人工确认**：

| 操作 | 原因 |
|---|---|
| 改任一生产 `.env` | 密钥/开关直接影响全链路；哈希与 PII 密钥误改不可逆 |
| 重启 promo | 所有登录态与在途站点请求受影响，需避开业务高峰 |
| 删除真实用户数据（`lead_source`/`leads`/`users`） | 不可恢复，涉及同意证据与审计 |
| 执行数据库迁移 | 只能前进，失败只能靠快照 |
| 切 `LEAD_PARAM_SIGN_MODE=enforce` | 物料未替换会导致渠道归因丢失 |
| 恢复生产库快照 | 覆盖写，必须先 `pm2 stop promo-api` 并核对 `DB_NAME` |
| 轮换 `INTERNAL_PHONE_HASH_KEY` / `LEAD_PII_KEY_V1` | 必须走双写/升版流程 |

**绝对禁止**：把 `.env` 提交进仓库或贴进工单/聊天；让 growth 直连 promo 库或在 growth 侧"补一个"哈希密钥；用 `migrate:down` / `alembic downgrade` 回滚生产；给 internal 加公网可达别名；为"清空间"删 `event_outbox` / `inbound_events`（破坏游标与对账）。

## 附录：待核实清单

| 项 | 原因 |
|---|---|
| growth 发布精确命令（rsync 参数、venv 复用或重建、`pip install` 步骤） | 仓库与服务器均无脚本，仅能从目录结构反推 |
| growth 库备份保障（RDS 自动备份开关与保留期） | 服务器无脚本，控制台不可见 |
| growth release 保留策略 | 已 10 个，无清理逻辑 |
| `SESSION_SECRET` 在 promo 中的实际用途 | `.env` 中存在，本次未定位到使用点 |
| 是否有外部拨测/告警通道 | 未发现配置化监控项 |
| 45 条历史 `order.first_approved` 是否要回填 | 取决于业务是否用这批数据算质量指标 |

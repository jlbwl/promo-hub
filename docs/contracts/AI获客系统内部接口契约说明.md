# AI 获客系统 ↔ 放单系统 · 内部接口契约说明（v1.3）

> **版本：1.3.0（2026-12-17）**。相对 v1.2.1 的变更：①新增反向调用——promo 管理端 → growth 的 AI 答疑知识库维护接口 `/internal/v1/kb/*`（仅 admin）；②知识库由静态文件改为数据库存储（草稿 + 不可变发布快照），版本号沿用 `kb-YYYY-MM-DD.N`；③入站方向使用独立密钥 `GROWTH_INTERNAL_KEYS`，不复用 `INTERNAL_KEYS`；④编辑/发布增加输入侧硬校验，输出侧数字白名单不变；⑤`ai_traces` 增加 `kbVersion` 供追溯。**只增不删**，未改任何既有字段名与必填性。

配套文件：`openapi.internal.v1.yaml`（字段级接口契约）。

本文件回答契约里"写不进 YAML"的部分：鉴权串、错误码、限流口径、枚举、URL 防篡改、事件游标、短信代发流程、手机号密文与回访、企微前置清单、冻结与演进规则。

> 已定决策：企微未认证（P5 延后）；走 `www.jlbtg.cn/growth-api/` 路径；短信走 promo 代理（growth 不持密钥）。
>
> P0 定稿时追加拍板的 4 项（详见第 11 节）：`users.phoneHash` 只回填 `users`；`sms_verify` 不构成同意；开启 `order.first_approved`（不含金额）；保留 `phoneEnc` 回访能力（方案见第 8 节）。

---

## 1. 鉴权：HMAC-SHA256

四个请求头（缺一即 401）：

| 头 | 说明 |
|---|---|
| `X-Jlb-Key-Id` | 密钥标识，支持双活轮换，形如 `growth-2026a` |
| `X-Jlb-Timestamp` | Unix 秒，与本机偏差 ≤ 300s |
| `X-Jlb-Nonce` | 16–64 位 `[A-Za-z0-9_-]`，600s 内不可重复（Redis 去重） |
| `X-Jlb-Signature` | 小写十六进制 HMAC-SHA256 |

签名串（**顺序与分隔符必须逐字节一致**）：

```text
signingString =
  METHOD            + "\n" +
  PATH              + "\n" +
  QUERY             + "\n" +
  TIMESTAMP         + "\n" +
  NONCE             + "\n" +
  SHA256_HEX(BODY)

signature = lowercase_hex( HMAC_SHA256(secret, signingString) )
```

- `PATH`：不含域名的路径，如 `/internal/v1/leads`
- `QUERY`：按 key 字典序升序、URL 编码后拼接；无查询串时为空串
- `BODY`：原始请求字节；GET/DELETE 为空串（空串的 SHA256 也要参与）
- 校验顺序：密钥状态 → 时间窗 → nonce 去重 → 签名（任一步失败统一 401，不回显原因）

密钥轮换：`INTERNAL_KEYS` 支持同时配置 2 个（旧 key 保留 14 天后下线），轮换不需要双方停机。

### 1.1 方向与密钥（v1.3 起双向）

| 方向 | 调用方配置 | 被调方校验 | keyId 示例 | 用途 |
|---|---|---|---|---|
| growth → promo | `PROMO_INTERNAL_KEYS` | `INTERNAL_KEYS` | `growth-2026a` | 线索、事件、短信、同意撤回 |
| promo → growth | `GROWTH_INTERNAL_KEYS` | `GROWTH_INTERNAL_KEYS` | `promo-2026a` | AI 答疑知识库维护（仅 admin） |

- **两个方向必须使用不同密钥**：任一方向泄露不影响另一个方向；禁止把 `INTERNAL_KEYS` 同时用于入站。
- 双方都只接受**本机回环直连**：调用方直连 `127.0.0.1`，请求不得带 `X-Forwarded-For` / `X-Real-IP`；
  Nginx 对两侧的 `/internal/` 都必须返回 404（应用内还有回环守卫 + HMAC 两层）。
- 签名串、四个头、时间窗与 nonce 规则对两个方向完全相同，见上文。

---

## 2. 错误码

复用 promo 现有 `{ code, message, data, timestamp }` 信封；新增 6xxx 段专用于内部调用，**只加不改**。

| code | HTTP | 含义 | 调用方处置 |
|---|---|---|---|
| 0 | 200 | 成功 | — |
| 400 | 400 | 参数校验失败 | 不重试，修参数 |
| 2004 | 400 | 手机号格式不正确 | 提示用户 |
| 2005 | 400 | 验证码错误 | 提示用户重输 |
| 2006 | 400 | 验证码过期/已作废 | 引导重发 |
| 429 | 429 | 触发限流 | 读 `Retry-After` 倒计时 |
| 6001 | 401 | 签名校验失败 | 不重试，告警 |
| 6002 | 401 | 时间戳超窗 | 校时后重试一次 |
| 6003 | 401 | nonce 重复 | 换 nonce 重试 |
| 6004 | 401 | 密钥已禁用 | 不重试，告警 |
| 6005 | 403 | 功能未开启（能力开关关闭） | 不重试 |
| 6101 | 409 | leadId 与 phoneHash 冲突 | 不重试，人工排查（ID 生成有问题） |
| 6102 | 400 | phoneHash 格式非法 | 不重试 |
| 6201 | 500 | 短信通道发送失败 | 退避重试 1 次，仍失败则提示"稍后再试" |
| 6301 | 400 | cursor 非法 | 重置为 0 全量重拉 |
| 6302 | 410 | cursor 早于保留窗口 | 触发对账流程（二期） |
| 6401 | 200 | 已撤回（幂等命中，非错误） | 正常推进 |

---

## 3. 限流口径

| 接口 | 维度 | 阈值 | 实现层 |
|---|---|---|---|
| `leads` | keyId | 60/min、2000/天 | promo Redis 固定窗口 |
| `identities.lookup` | keyId | 300/min | 同上 |
| `events` | keyId | 60/min | 同上 |
| `consent/revoke` | keyId | 30/min | 同上 |
| `kb/*`（promo → growth） | keyId | 60/min | growth 侧固定窗口（管理端低频人工操作） |
| `sms/send` | 单号码 | **1/min、5/天**（沿用 `SMS_RATE_PHONE_*`） | promo `smsSendLimiter` |
| `sms/send` | 来源 IP | **20/天**（沿用 `SMS_RATE_IP_PER_DAY`） | 同上 |
| `sms/send` | keyId | 60/min | 新增 |
| `sms/verify` | 单号码 | 10/min | 新增 |
| `sms/verify` | keyId | 300/min | 新增 |

- 限流**只在 promo 侧**做（growth 侧可再加一层"用户体验级"节流，但不得作为唯一防线）。
- 超限响应带 `Retry-After` 与 `X-RateLimit-Limit`（与现有 `smsSendLimiter` 行为一致）。
- 限流存储异常时放行（沿用现有降级策略），由上层告警兜底。

---

## 4. 枚举与 URL 规范

### 4.1 channel

`douyin` `xiaohongshu` `shipinhao` `kuaishou` `tieba` `zhihu` `wecom_kf` `wecom_group` `referral_share` `offline` `manual_import` `other`

- `wecom_kf` 专指"微信客服会话"，`wecom_group` 指"群活码/群聊"；两者不混用。
- `referral_share` 仅用于将来站内分享参数，**与 `orders.sharerId` 归属无关**（见第 7 节）。
- 任何未知值一律落 `other`，不得 500。

### 4.2 campaignId

正则 `^[a-z0-9][a-z0-9_-]{2,31}$`，例如 `dy_2026w12_a1`。

- **服务端白名单校验**：growth 侧必须存在该 campaign 且状态为 active，否则降级为 `other` 并计数 `campaign_unknown`。
- 禁止把用户输入直接当 campaignId 透传。

### 4.3 consentSource

`h5_form`（落地页勾选）· `wecom_session`（用户在会话里主动发手机号）· `manual_import`（人工导入）· `other`

- **`sms_verify` 已从枚举移除（P0 定稿）**：验证码只证明"号码可控"，**不构成个人信息处理同意**。
- 举证口径：唯一的同意依据是 `consent` 对象（`version` + `textHash` + `source` + `acceptedAt` + `ip` + `userAgent`），且 `textHash` 必须是用户当时看到的**全文哈希**，正文快照同步存 growth 侧 `consent_evidence`。
- `wecom_session` 场景的举证 = "用户主动发送手机号的那条入站消息"（`consentMessageId` + `occurredAt`），不做补勾选。

### 4.4 matchStatus / leadStatus

| 枚举 | 取值 | 说明 |
|---|---|---|
| matchStatus | `unmatched` / `matched` / `registered` / `revoked` | 与放单账号的匹配结果；`revoked` = 已撤回同意，**撤回后不得被 upsert 复活**（不写回 phoneHash、不改状态、不回填渠道） |
| leadStatus | `unverified` / `verified` / `registered` / `revoked` / `expired` / `anonymized` | `unverified` = 手机号未验证（短信失败也不丢线索）；`anonymized` = 注册账号注销后保留统计行但个人数据已清空 |

### 4.5 留资页 URL 规范

```text
https://www.jlbtg.cn/growth-api/p/{campaignId}?ch=douyin&cp=dy_2026w12_a1&ts=1765862400&sig=K7Q2M9XZ4B1C
```

| 参数 | 必填 | 规则 |
|---|---|---|
| `ch` | 是 | channel 枚举；非法值降级 `other` |
| `cp` | 是 | campaignId 正则；不存在则降级 |
| `ts` | 是 | 链接生成时间（Unix 秒），有效期 7 天 |
| `sig` | 是 | `HMAC_SHA256(LINK_SECRET, "{ch}|{cp}|{ts}")` 取前 16 位 base32 |

防篡改规则：

1. 签名不匹配 → **不拒服务**，落 `channelTrust=untrusted`、`channel=other`，并计数 `link_sig_invalid`。
   理由：丢一条线索的代价远大于统计污染，且渠道参数不涉及资金。
2. `cp` 与 `ch` 必须相互一致（campaign 表里绑定的 channel），不一致按 `untrusted` 处理。
3. 链接密钥与 HMAC 内部密钥**分开**（`LINK_SECRET` 泄露不影响服务间鉴权）。
4. 落地页不接收任何 PII 之外的参数（禁止 `?phone=` 预填，避免手机号进入 URL、日志、Referer）。

> 附带收益：抖音站内不允许直接放微信号/二维码，落地页是合规且可统计的中间层 —— 这也是路径方案比"直接上活码"更稳的一点。

---

## 5. 事件与游标语义

### 5.1 事件清单

| type | 是否 MVP | 用途 | 明确不含 |
|---|---|---|---|
| `user.registered` | 必须 | 线索→注册回填、渠道 ROI 分母 | 手机号、昵称、团队名 |
| `order.first_approved` | **已定：开启** | 衡量"有效粉"质量（首单通过），是唯一客观质量信号 | **金额、佣金、结算口径** |
| `user.deleted` | 必须 | 通知 growth 清理映射 | 删除原因以外的资料 |

> **v1.2.0 补漏：事件 payload 必须带关联键。**
> 20 年 12 月实测发现：`user.registered` 只回传 `userId`、`order.first_approved` 只回传 `orderId`，
> growth 拉过去无法映射回**任何**线索（45 条历史事件全部 `unmatched`），"留资→注册→首单"整条漏斗算不出来。
> 现约定：
>
> | 事件 | 关联键 | 约定 |
> |---|---|---|
> | `user.registered` | `phoneHash`（+ `phoneHashKeyId`） | 与 `lead_source.phoneHash` **同算法、同 keyId（h1）**；用户无哈希时**整个字段不出现**（不返回 null），下游据此区分"没有哈希"与"空串" |
> | `order.first_approved` | `userId` | 缺失时给空串占位，保持字段形状稳定 |
>
> 仍未回传的规划字段：`user.registered.isNewUser` / `acquiredChannel` / `acquiredCampaignId`（本次不动，留待补实现）。

`order.first_approved` 的定位（已定开启）：**只回答"这条渠道来的粉有没有真的做成单"**，与业绩归属/分成分文无关，因此契约里强制不含任何金额字段（只有 `orderId`、`approvedAt`、`productCount`）。保留开关 `ENABLE_QUALITY_EVENTS` 用于应急关闭，但默认开启；关闭只影响质量指标，不影响主链路闭合。

### 5.2 游标：用 `seq`，不用时间戳

- `seq` 为 promo 侧 `event_outbox.seq`（BIGINT AUTO_INCREMENT，单调、唯一、不复用）。
- 时间戳不可作游标：同秒多条、时钟回拨、写入提交顺序与自增顺序不一致，都会导致漏读。
- **一致快照**：首次请求返回 `upperBound`（本轮快照上界）；后续同轮请求原样回传，直到 `hasMore=false`，再以 `nextCursor` 为新的 cursor 开下一轮。避免"边写边读永远追不上"。

### 5.3 不丢 / 不重的读法

```text
loop:
  resp = GET /events?cursor=C&upperBound=U&limit=100
  for e in resp.events:            # 按 seq 升序
      apply_idempotent(e)          # 以 eventId 为幂等键 upsert
  C = resp.nextCursor              # 只有整批处理成功才推进
  U = resp.upperBound              # 首轮为空，由服务端生成
  if not resp.hasMore: break
```

- **不重**：`eventId` 唯一 + growth 侧 upsert；重复拉同一条不产生副作用。
- **不丢**：游标只在整批成功落库后推进；任一条失败则整批重试（天然 at-least-once）。
- **不卡**：未知 `type` 直接跳过并推进游标（记录 `unknown_event_type` 计数）。
- **保留期**：`event_outbox` 保留 180 天；cursor 落在窗口外返回 6302，走人工对账。

### 5.4 3 秒安全延迟（游标正确性必需）

`event_outbox.seq` 是自增列，按**分配顺序**生成、不保证**提交顺序**：并发事务下可能出现 seq=101 先提交、seq=100 后提交。若只按 `seq > cursor` 读，某一批就会把"seq 更小但尚未提交"的记录永久跳过。

因此可读窗口额外加一条：`occurredAt <= NOW(3) - INTERVAL 3 SECOND`。3 秒远大于普通事务耗时，可把在途事务排除在可读范围外；代价是事件可见性延迟约 3 秒（增长域不涉及实时业务，可接受）。

---

## 6. 短信代发设计（growth 不持密钥、不落明文）

### 6.1 谁做什么

| 环节 | 归属 | 说明 |
|---|---|---|
| 号码格式校验 | promo | 复用 `/^1[3-9]\d{9}$/` |
| 验证码生成 | promo | `crypto.randomInt`，6 位 |
| 存储 | promo | Redis，键 `sms:code:int:{scene}:{phoneHash}`（用哈希而非明文：key 会进 MONITOR/慢日志），TTL 300s |
| 发送 | promo | 阿里云 SMS（密钥只在 promo `.env`） |
| 频控 | promo | 号码 1/min、5/天；IP 20/天；keyId 60/min |
| 校验与消费 | promo | 一次性消费 + 跨进程锁；失败 5 次作废 |
| 展示/交互 | growth | 只做倒计时、错误文案、重发按钮 |

**场景隔离**：内部调用使用独立命名空间 `sms:code:int:{scene}:{phone}`，与现有登录验证码 `sms:code:{phone}` 完全隔离 —— 因此**不会出现"登录验证码被拿去验线索"**的串用，也无需改动现有登录逻辑。

### 6.2 时序

1. 用户在落地页填手机号 + 勾选同意 → 点"获取验证码"。
2. growth → `POST /internal/v1/sms/send`（`phone/scene/requestId/sourceIp`）。
3. promo 校验 → 频控 → 生成 → 存 Redis → 调阿里云 → 返回 `{expiresIn:300, resendAfterSeconds:60}`。
4. 用户填码 → growth → `POST /internal/v1/sms/verify`。
5. promo 消费验证码 → 返回 `{verified, phoneHash, registered, promoUserId?}`。
6. growth：把 `phoneHash` 与本地 lead 的哈希比对（必须一致，防"验了另一个号"），成功则带 `phoneVerifiedAt` **再次幂等提交 leads**（`unverified → verified`）。
7. **线索在步骤 2 之前就已落库**（`leadStatus=unverified`）——短信挂了只影响"已验证"标记，不会丢线索。

### 6.3 失败如何表现给用户

| 场景 | growth 表现 |
|---|---|
| 400（号码格式） | 表单内联报错，不发送 |
| 429 | 按钮倒计时 N 秒（读 `Retry-After`），文案"发送过于频繁，请 N 秒后重试" |
| 6201 / 500 | "验证码发送失败，请稍后重试"，保留已填内容，不阻塞后续"稍后再试" |
| 网络不可达 | 同上；线索仍以 `unverified` 落库（若 leads 也失败则进本地 outbox 重试） |
| 2005/2006 | "验证码错误或已过期，请重新获取" |

### 6.4 明文手机号：如何做到"不落盘"

| 位置 | 是否出现明文 | 说明 |
|---|---|---|
| 浏览器表单 | 是（不可避免） | 输入框 `type=tel`，页面禁 Referer 外泄 |
| growth 请求内存 | 是（瞬时） | 只在单次请求上下文，不写日志、不写 trace、不进异常堆栈 |
| growth 数据库 | **否** | 只存 `phoneHash` + `phoneTail`（后四位） |
| growth 日志 | **否** | 统一脱敏为 `138****8000`；禁止记录请求体 |
| promo 数据库 | **仅密文** | `lead_source.phoneEnc`（AES-256-GCM，见第 8 节）；`lead_source.phoneHash` 明文只是哈希，不可逆 |
| 验证码存储 | **否** | Redis `sms:code:int:*`，TTL 300s，非持久库 |
| 备份/导出 | **否** | 导出默认关闭（含 `phoneEnc`）；单条解密需 admin + 理由 + 审计 |
| 回访需求 | **是（密文）** | `phoneEnc` 保留最长 180 天、注册成功即刻清空；完整方案见第 8 节 |

`phoneHash` 算法：`HMAC_SHA256(normalizePhone(phone), key)` → 小写十六进制 64 位。

- **规范化是哈希口径的一部分**：先去空白/分隔符、全角转半角、去零宽字符、剥离 `+86/0086/86` 前缀，再校验 `^1[3-9]\d{9}$`；不可规范化（掩码号、座机、位数不符、含字母）一律不产生哈希。同一号码的不同写法**在哈希函数层面**必须得到同一个哈希。
- **注意分层**：HTTP 契约层仍然严格（`phone` 必须已是 11 位），脏写法由调用方先规范化；服务端的 `normalizePhone` 只是**防御性归一化**，不放开入参校验。
- `keyId` 是「算法 + 规范化规则 + 密钥」三者的**联合版本号**：换密钥要升版，**改规范化规则也必须升版**，否则两批哈希混在一起无法分辨来源。换版需双写过渡期，否则历史线索全部失配。
- 唯一实现只能有一份（`normalizePhone` / `hashPhone`），回填、`leads`、`sms`、`user.registered`、`consent.revoke` 必须全部复用，禁止各自 `trim`。

---

## 7. 数据落库建议

### promo 侧（P1 改动清单，均为新增，不动资金域）

| 对象 | 内容 |
|---|---|
| `lead_source`（新表） | `leadId`(PK) `phoneHash`(idx) `phoneTail` `phoneEnc`(可空，密文) `phoneEncKeyId` `phoneEncAt` `channel` `campaignId` `channelTrust` `consentVersion` `consentTextHash` `consentSource` `consentAcceptedAt` `consentIp` `consentUserAgent` `phoneVerifiedAt` `leadStatus` `promoUserId`(nullable) `piiPurgedAt` `createdAt` `updatedAt` `consentRevokedAt` |
| `users`（加列） | `phoneHash`（nullable，索引；**存量回填只覆盖 `users`，不含 `managers` / `admins`**）、`acquiredChannel`、`acquiredCampaignId` |
| `lead_pii_access_log`（新表） | `id` `leadId` `adminId` `reason` `reasonNote` `ip` `userAgent` `revealedAt`：每次解密一条，只追加 |
| `lead_pii_cleanup_run`（新表） | `id` `startedAt` `finishedAt` `scanned` `purged` `failed` `errorSample`：到期清理任务的运行记录 |
| `event_outbox`（新表） | `seq`(PK AUTO_INCREMENT) `eventId`(uniq) `type` `version` `occurredAt` `promoUserId` `leadId` `phoneHash` `payload`(JSON，不含金额) `createdAt` |
| 路由 | `/internal/v1/*`（HMAC 中间件 + 限流 + 审计），Nginx 不建 location |
| 短信 | 内部命名空间 `sms:code:int:*`（不动现有登录链路） |

### growth 侧

`lead`（哈希为主）+ `campaign`（渠道活动与链接签名）+ `conversation` / `message`（统一入站/出站模型）+ `event_cursor`（单行游标）+ `outbox`（对 promo 的失败重试）+ `consent_evidence`（文案快照全文 + textHash）。

### 与 `orders.sharerId` 的解耦（四条硬规则）

1. `sharerId` 只属于分佣域，只出现在 `orders`；`lead_source` 只属于增长域。
2. growth 永不写 `orders.sharerId`；AI 渠道用户下单的归属规则与普通用户**完全一致**。
3. 归因粒度不同：`sharerId` 归"人"，`lead_source` 只归"渠道/活动"。
4. 前端参数不互通：`?sharerId=` 与 `?ch=&cp=` 分开解析、分开落库；同时出现以登录身份为准。

---

## 8. 手机号密文（phoneEnc）与回访（P0 定稿：保留）

### 8.1 存哪里：只有 promo 存密文

- 密文只落 `promo.lead_source.phoneEnc`；**growth 不持任何副本**（只有 `phoneHash` + `phoneTail`）。
- 理由：解密发生在 promo 管理后台；growth 被拖库也拿不到可解密数据，攻击面减半。

### 8.2 加密方案

| 项 | 定稿 |
|---|---|
| 算法 | AES-256-GCM，随机 96-bit IV，128-bit 认证标签 |
| 密文格式 | `v1:base64(iv[12] ‖ ciphertext ‖ tag[16])`，前缀即 `keyId`，可按条判断版本 |
| AAD（附加认证） | `leadId|channel|campaignId`，防止把 A 的密文搬到 B 记录上（搬运即解不开） |
| 密钥 | 独立 `LEAD_PII_KEY_V1`（32 字节 base64），**不复用** `JWT_SECRET`、短信 AK 或任何现有密钥 |
| 存放 | promo 服务器 `current/api/.env`（600 权限，随发布继承）；**不进 GitHub Secrets、不进仓库** |
| 加载 | 进程启动读入内存，不写临时文件、不打日志、不在异常信息中回显 |
| 供应商 | P0 用 env；预留 `PII_KEY_PROVIDER=env|kms` 开关，暂不引入 KMS（避免多一个云依赖） |
| 轮换 | 配置 `LEAD_PII_KEY_V2` → 双读单写 → 后台按批重加密 → 校验全为 V2 → 下线 V1 |
| 不加密 | `phoneHash`（不可逆）、`phoneTail`（后四位） |

### 8.3 谁能解密：只有 admin，且必须留痕

| 角色 | 解密 | 说明 |
|---|---|---|
| admin | ✅ 单条 | 必须选理由 + 二次确认 |
| manager（产品经理） | ❌ | 只能看渠道聚合与脱敏列表 |
| growth 服务 | ❌ | 本来就没有密文 |
| 任何导出 | ❌ | 导出接口一律剔除 `phoneEnc` / 明文列 |

解密接口（promo 后台用，**不属于 internal 契约**）：`POST /api/admin/leads/{leadId}/reveal-phone`

- 必填 `reason`：`callback_unregistered` / `user_request_verify` / `risk_check` / `other`（`other` 必须写 `reasonNote`）
- **同意版本闸门**：若该线索 `consentVersion` 早于"含回访用途"的文案版本，**直接拒绝解密**（返回"该线索同意范围不含回访"）
- 明文只出现一次：前端展示 30 秒后自动遮蔽；不写 `localStorage` / `sessionStorage`；不提供导出/复制按钮
- 每次解密写 `lead_pii_access_log`（adminId / leadId / reason / ip / ua / 时间），只追加不可改
- 限流：单 admin 20 次/小时、100 次/天；全站 200 次/天；超限 429 + 告警
- 日志：该路由响应体不进访问日志；`logRedaction` 增加对应用例（明文不得进日志/异常栈）
- 告警：单 admin 1h >20 次、全站日 >200 次、非工作时段解密 >10 次

### 8.4 到期清理：180 天，单一时钟

- **执行侧 = promo**（密文在 promo），用**系统 cron 调一次性脚本**，不用进程内 `setInterval`（单实例重启会丢调度，多实例会重复执行）。
- 任务：`scripts/lead-pii-cleanup.ts`，每日一次；Redis `SETNX` 持锁防重入；单批 500 条；幂等可重跑。
- 运行记录写 `lead_pii_cleanup_run`；**连续 2 次失败**或**最近成功时间 >26h** 触发告警（复用现有部署告警通道）。
- 删除阶梯（单一时钟 = 首次留资 `createdAt`）：

| 状态 | phoneEnc | phoneHash / phoneTail / consentIp / ua | lead 行 |
|---|---|---|---|
| 未注册（`unverified`/`verified`） | 保留至第 180 天 | 保留至第 180 天 | 第 180 天**整行删除**（含 hash，即"连 hash 都不留"） |
| 已注册（`matched`/`registered`） | **注册成功即刻清空** | hash 随账号生命周期（注销即删） | 保留（channel / consent 证据） |
| 已撤回（`revoked`） | 撤回当次清空 | 撤回当次清空 | 仅保留 `leadId` + `consentRevokedAt`（无任何个人数据） |
| 账号已注销 | 清空 | 清空 | 保留统计行并置 `anonymized` |

**两套期限是否冲突：不冲突，已收口。** 此前"未注册线索 180 天直接删、连 hash 都不留"与"`phoneEnc` 保留 180 天"用的是**同一个到期时点**；`phoneEnc` 的实际存活是 `min(180 天, 注册时刻)`，只会更短、不会更长。**注册成功即清空密文**是这条规则能自洽的关键——否则就会出现"账号里已有手机号、线索里还留一份可解密副本"的冗余风险。

### 8.5 与撤回/删除通道联动

`consent/revoke` 在 promo 侧固定为一次事务内的 UPDATE：

```text
phoneEnc = NULL, phoneEncKeyId = NULL, phoneEncAt = NULL,
phoneHash = NULL, phoneTail = NULL,
consentIp = NULL, consentUserAgent = NULL,
piiPurgedAt = now(), consentRevokedAt = now()
```

- 响应返回 `piiCleared=true` 与 `clearedFields[]`，growth 据此删自己的会话原文。
- **如何验证真删干净（四道）**：
  1. UPDATE 后同事务回读，断言上述字段全为 `NULL`，否则回滚并报错；
  2. 每日对账：`WHERE consentRevokedAt IS NOT NULL AND (phoneEnc IS NOT NULL OR phoneHash IS NOT NULL)` 必须为 0，非 0 告警；
  3. 到期清理任务同样产出"清理后残留为 0"的断言并落 `lead_pii_cleanup_run`；
  4. 备份侧：撤回**不追溯历史备份**（技术上不可行），在隐私规则中如实写明备份保留周期，过期自然消失。
- 时效：撤回即时生效；若 internal 调用失败进 outbox，**24 小时内必须重试成功**，否则告警。

### 8.6 合规面：同意文案补充（可直接用）

留资页勾选文案改为：

> 我已阅读并同意《个人信息处理规则》，同意平台使用我填写的手机号与我联系，用于账号注册、业务办理、流程通知，**以及在未完成注册时通过电话或微信进行回访**。手机号最多保存 180 天，注册成功后不再单独保存、随账号管理；我可随时要求删除或撤回同意。

配套硬约束：

- 勾选框**默认不勾选**，不勾无法提交；`consentVersion` 与 `textHash` 必须严格对应这一版文案（**改文案即升版本号**）。
- 回访用途**必须与 consent 绑定**才有解密资格：`consentVersion` 早于含"回访"表述的版本 → 禁止解密。这是"保留可解密手机号"之后最重要的一条约束。

### 8.7 需要法务确认（新增）

- 备份与"删除权"的边界表述：技术上无法从历史备份单点删除，需在隐私规则中明示"备份保留 N 天后自然覆盖"。

---

## 9. 企微（微信客服 kf）前置清单

### 9.1 现在就能做（不等认证，且做了不返工）

| 项 | 说明 |
|---|---|
| 回调路由骨架 | `GET/POST /growth-api/wecom/callback/kf`；未配置 token/aeskey 时返回 503 + 日志（不是 404/500） |
| `ChannelAdapter` 接口与 `Capabilities` | `verify/parse/send` + 能力位；MVP 只实现 `h5_form` |
| 能力开关 | `WECOM_ENABLED=false`、`WECOM_MODE=none|kf`；所有企微调用集中在一个 `WeComClient` |
| 统一消息模型 + 幂等 | `conversation/message`、`providerMsgId` 去重（kf 会重复拉取，这条必须有） |
| 主动触达占位 | `ProactiveSender` 的 `Noop` 实现（kf 本就不支持主动加好友，接口形态一致） |
| 服务器出口 IP 清单 | 提前记录（认证后要填"可信 IP"白名单） |
| 客服话术/欢迎语/菜单文案 | 业务侧先定稿，接入时直接配 |
| 域名与备案确认 | `www.jlbtg.cn` 已备案；确认主体与企微认证主体一致 |

### 9.2 必须等认证/开通（顺序不可颠倒）

1. **企业微信认证**（营业执照 + 对公打款/法人验证，审核周期以官方为准）→ 这是所有后续的闸门。
2. **开通「微信客服」** 并创建客服账号（每个客服账号对应独立的链接/二维码，即我们的"渠道活码"）。
3. **获取 kf 专属 `token` / `encodingAESKey`**（回调配置用，与自建应用的不同）。
4. **可信域名校验**：认证后后台下载 `WW_verify_xxx.txt`，放到站点根目录 → 需要手工加一条 Nginx exact location（模板里已有同类写法可参照）。
5. **可信 IP 白名单**：填入服务器出口 IP。
6. **配置回调 URL**：`https://www.jlbtg.cn/growth-api/wecom/callback/kf`。
7. **联调 `sync_msg`**：kf 回调只通知"有新消息"，必须主动拉取并持久化 `cursor`；消息在服务端有保留期限制，因此"先落库、后处理"是硬要求，不是优化项。

### 9.3 接入前必须接受的两个业务约束

- kf 只能由**客户主动发起**会话（通过客服链接/二维码），不能主动加好友 → 与"不主动加好友"一致，但意味着**引流入口必须有人主动点击**。
- 客服会话有回复时限（以官方最新规则为准），超时后需客户再次发言 → SOP 触达不能假设"随时可推"。

---

## 10. 冻结 vs 可追加

### 10.1 P0 必须冻结（改动 = 破坏性变更）

- 路径前缀 `/internal/v1` 与 6 个 `operationId`
- HMAC 四个头名、签名串拼接顺序、±300s 时间窗、600s nonce 去重
- 响应信封 `{ code, message, data, timestamp }`
- `leadId` 语义与幂等（含 409 冲突规则）
- `phoneHash` 算法（含 `normalizePhone` 规范化口径）与 keyId 联合版本化
- `events` 的 `seq` 游标与 `upperBound` 一致快照
- `consent` 四个必填字段（`version` / `textHash` / `source` / `acceptedAt`），且**同意只来自留资页勾选/用户主动发送，`sms_verify` 永不作为来源**
- `channel` 基础枚举（含 `other`）、`campaignId` 正则
- `sms` 的 `scene` 命名空间与频控口径
- `phoneEnc` 归属（只存 promo）、AAD 规则、加密格式前缀、解密闸门（同意版本 + admin + 理由）
- 保留阶梯（180 天单一时钟 / 注册即清密文 / 撤回同批清空）
- （v1.3）`/internal/v1/kb` 路径前缀、`kb-YYYY-MM-DD.N` 版本号语义、发布快照只增不改、
  入站密钥 `GROWTH_INTERNAL_KEYS` 与回环守卫

### 10.2 可后续追加（不破坏兼容）

新增 channel / event type / scene / 错误码；新增可选字段；新增能力位（`channelCapabilities`）；新增接口（如 `leads/{id}/events`）。

### 10.3 明确禁止

删除字段、改字段语义、改枚举拼写、在 v1 内加金额/佣金字段、让 growth 直接读写 promo 业务表。

### 10.4 版本演进规则

1. **只加不删**；消费方必须忽略未知字段、对未知枚举值容错（未知 → `other`、未知事件 → 跳过但推进游标）。
2. 破坏性变更 → 新开 `/internal/v2`，v1 至少并行保留 90 天。
3. 契约文件放 `promo-hub/docs/contracts/`，growth 侧 CI 拉取做 schema 校验（`openapi-diff` 或 spectral）；**两边都不许手写字段名**。
4. 每次新增枚举/字段，同步更新本说明与 YAML，并在 PR 里注明"兼容性：是/否"。

---

## 11. P0 已定事项（原「待确认」）

| # | 事项 | 结论 | 落地位置 |
|---|---|---|---|
| 1 | `users.phoneHash` 存量回填范围 | **只回填 `users`**，不含 `managers` / `admins`；回填完成前 `identities.lookup` 恒为 `unmatched`，必须在 P1 上线前跑完 | 第 7 节、`openapi` 的 `IdentityLookupResult` |
| 2 | `sms_verify` 是否构成同意 | **不构成**。同意只来自留资页勾选（`h5_form`）或用户主动发送手机号（`wecom_session`）；`sms_verify` 已从 `consentSource` 枚举移除 | 第 4.3 节、`openapi` 的 `ConsentSource` |
| 3 | `order.first_approved` 是否开启 | **开启**，仅用于质量统计；契约内**禁止任何金额字段**（只有 `orderId` / `approvedAt` / `productCount`） | 第 5.1 节、`openapi` 的 `EventOrderFirstApproved` |
| 4 | 是否保留 `phoneEnc` 回访能力 | **保留**：AES-256-GCM + 独立密钥 + 仅 promo 存储 + admin 带理由解密 + 180 天自动清除 + 注册即清空 + 撤回同批清空 | 第 8 节全章、`openapi` 的 `x-pii-policy` |

> 仍未决（不影响 P0 冻结，但需在 P1 前给出口径）：`order.first_approved` 的统计窗口（建议"注册后 7 天内"）与渠道质量阈值（建议首次只做展示不做告警）。

---

## 12. 尚未实现的能力（v1.1 登记）

| 能力 | 归属 | 状态 | 影响 |
|---|---|---|---|
| 回访手机号解密 `POST /api/admin/leads/{leadId}/reveal-phone` | promo 管理端（非 internal 契约） | **P1 未实现** | `lead_source.phoneEnc` 当前**只写不读**，无法回拨未注册线索 |

实现时必须同时满足（否则不应上线）：

- 仅 `admin` 可调用；`manager` 与 growth 一律不可；
- 必填「解密理由」（`other` 需补说明）+ 二次确认；
- 每次调用写 `lead_pii_access_log`；明文只显示 30 秒、不落前端存储、不提供导出；
- 限流与告警：单 admin 20 次/时、100 次/天，全站 200 次/天，超限 429 + 告警；
- 同意版本闸门：`consentVersion` 早于"含回访用途"的版本直接拒绝解密。

---

## 13. AI 答疑知识库内部接口（promo → growth，v1.3 新增）

### 13.1 为什么需要这组接口

知识库原先硬编码在 growth 的 `app/knowledge/kb_v1.json`：改一条口径等于改代码发版。
现改为数据库存储，管理端（promo `/admin/`）维护，**点发布即生效，不重启、不发代码**。

隔离约束不变：promo **不直连** growth 的库，所有读写经 growth 的
`/internal/v1/kb/*`（HMAC + 回环），与现有 `growth → promo` 的隔离原则对称。

### 13.2 数据模型（growth 侧）

| 对象 | 语义 |
|---|---|
| `kb_entries` | **草稿**（管理端编辑）；保存只改这里，不影响线上 |
| `kb_versions` | 已发布版本元信息（`version` 主键、条目数、发布人、说明、发布时间） |
| `kb_version_entries` | 版本快照（不可变，含 `enabled`；历史版本可完整回看） |
| `internal_nonces` | 入站 HMAC 的 nonce 去重（600s），等价于 promo 的 Redis SETNX |
| `ai_traces.kb_version` | 本次回答依据的版本号，追溯"某天的回答基于哪一版" |

首次启动时若三张 KB 表为空，growth 用 `kb_v1.json` 灌一次种子，并按文件里的版本号
（例如 `kb-2026-12-17.1`）发布首个快照；之后不再读文件。

### 13.3 接口清单（仅 admin）

| 方法 | 路径 | operationId | 说明 |
|---|---|---|---|
| GET | `/internal/v1/kb/entries` | `listKbEntries` | 草稿列表 + 线上版本元信息 + `dirty` |
| PUT | `/internal/v1/kb/entries/{entryId}` | `updateKbEntry` | 部分更新草稿 / 启用停用 |
| POST | `/internal/v1/kb/publish` | `publishKb` | 发布草稿，生成 `kb-YYYY-MM-DD.N` 快照 |
| GET | `/internal/v1/kb/versions` | `listKbVersions` | 版本历史（倒序，`limit` 1–100） |
| GET | `/internal/v1/kb/versions/{version}` | `getKbVersion` | 某版本全部条目（含停用） |

promo 管理端对应路由为 `/admin/kb/*`，用 `requireAdmin`（**仅 admin**，manager 不可）；
growth 侧只认 HMAC 密钥，不解析 promo 的用户身份。字段级定义见
`openapi.internal.v1.yaml` 的 `Kb*` schema。

### 13.4 版本号与发布

- 版本号格式 `kb-YYYY-MM-DD.N`，日期取**东八区自然日**，N 为当天第 N 次发布（从 1 开始）；
- 版本号**只能由 growth 生成**，调用方不能指定；时钟回拨时顺延到未占用序号，不覆盖历史；
- 发布成功后 growth 立刻失效本地缓存，下一次答疑即用新版本（无需重启）；
- 快照只增不改：任何"改回旧内容"都必须产生新版本，历史版本永远可查。

### 13.5 输入侧硬校验（编辑与发布都拦）

以下内容命中即 **400 + 6006**，`data.errors` 返回逐条原因，整单拒绝、不落半条脏数据：

- 佣金/提成/返点/抽佣/分成/分红/返利/单价；
- 结算周期、到账/打款时效、`T+N`、日结/周结/月结；
- 收益/通过率承诺（包赚、稳赚、保底、保证通过、100% 等）与区域/团队产能承诺；
- 金额、比例、`元/单`；保证金/培训费/加盟费/押金/垫资/服务费；
- 拉人/裂变/返利/分销；外部链接、二维码、微信号/QQ；
- 错误撤回口径（`交单前可随时撤回`、`提交后不可撤回`、`收单前可随时撤回` 等带「随时」的变体）。

发布时对**所有启用条目**重新跑一遍规则，并拒绝"没有任何启用条目"的空库发布。
输出侧防线不变：模型答案里的数字仍必须在命中条目中出现过（数字白名单）。

### 13.6 错误码与失败表现

| 场景 | growth 返回 | promo 管理端表现 |
|---|---|---|
| 未签名 / 时间窗 / nonce 重放 / 密钥错 | 401 + 6001（统一不回显原因） | 503 + 提示核对 `GROWTH_INTERNAL_KEYS` |
| 功能未开启（未配置密钥/开关关闭） | 403 + 6005 | 403 + "知识库服务未配置" |
| 参数或内容校验失败 | 400 + 6006（`data.errors`） | 400 + 逐条原因（前端提示） |
| 条目/版本不存在 | 404 + 6009 | 404 |
| 并发发布冲突 | 409 + 6008 | 409，可重试 |
| growth 不可达/超时/5xx | — | 502/503 + "知识库服务暂时不可用" |

### 13.7 兼容性

纯新增：新路径、新表、新枚举（`ai_traces.kb_version` 带默认空串），
不改任何既有接口字段与语义；未配置 `GROWTH_INTERNAL_KEYS` 时知识库维护页不可用，
但不影响留资、事件拉取与线上答疑（继续用最近已发布版本）。

## 14. 线索撤回/删除（promo 管理端 → growth）

入口：promo 管理端「AI 获客线索」明细页「撤回/删除」（仅 `admin`）。由 promo 发起，
先调 growth，再清 promo 自己的 `lead_source`；growth 明确 404（它没有这条线索）时
继续本地撤回，其他失败一律中止、两侧都不动。

`POST /internal/v1/leads/revoke`（HMAC 与 `/internal/v1/kb/*` 完全一致，仅回环可达）

```json
{
  "leadId": "lead_xxx",
  "phoneHash": "64 位 hex（可选，leadId 对不上时兜底匹配）",
  "source": "promo_admin",
  "operator": "管理员昵称或 ID",
  "reason": "用户要求删除 / 用户撤回同意 / 误留资 / other"
}
```

```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "leadId": "lead_xxx",
    "revoked": true,
    "alreadyRevoked": false,
    "piiCleared": true,
    "clearedFields": ["phone_hash", "promo_user_id", "phone_tail", "consent_ip", "consent_user_agent"],
    "auditId": "rev_xxx",
    "revokedAt": "2026-12-17T18:31:57"
  }
}
```

语义：

- **先标记、后清理**：墓碑（`consent_revoked_at` + `lead_status=revoked`）与
  `lead_revocations(status=marked)` 同事务先提交；随后清 PII，完成回写
  `pii_cleared_at` 与字段名。清理失败返回 500 + 6500，墓碑保留，可重试补清；
- 幂等：重复调用返回 `alreadyRevoked=true`，并补做未完成的清理；
- 线索不存在：`404 + 6404`（promo 视为"growth 无此线索"，继续本地撤回）；
- 审计只存字段名与动作，不存号码/哈希/IP 值；
- 不改 promo `users.phone`，不改订单状态机与资金链路。


# AI 获客渠道 ROI 只读看板

面向运营/管理员的只读分析页：回答「哪条渠道、哪个活动带来的留资最多、注册转化最好」，并查看最近的线索（手机号仅后四位）。

- 管理端页面：`/admin/lead-roi`（管理后台 → 营销与拉新 → 获客渠道 ROI）
- 聚合接口：`GET /api/admin/lead-roi/summary`
- 线索列表：`GET /api/admin/lead-roi/leads`
- 数据来源：`lead_source`（growth 通过 `POST /internal/v1/leads` 写入）

## 鉴权

两个接口都使用统一的 `requireManager`（`admin` / `manager` 可访问，普通用户 403，未登录 401）。
服务端强制鉴权与筛选，前端菜单隐藏不作为安全边界；没有新增任何权限角色或第二套权限体系。

## 聚合口径

| 指标 | 口径 |
| --- | --- |
| 有效留资 | `lead_source` 行数，且 `consentRevokedAt IS NULL` |
| 首触留资 | 有效留资中 `firstTouch = 1` 的行数（同一手机号只算最早一条） |
| 已注册 | 有效留资中 `promoUserId` 非空的行数 |
| 注册转化率 | 已注册数 / 有效留资数，百分数保留 2 位；分母为 0 时返回 0 |
| 已撤回 | `consentRevokedAt` 非空的行数，**单独列示** |

维度：

- 按 `channel`
- 按 `channel × campaignId`
- 按日趋势（区间内缺失日期补 0）

时间范围默认近 30 天（含今天，北京时间自然日），最长 366 天；`from` / `to` 为 `YYYY-MM-DD`。
筛选参数：`channel`、`campaignId`（列表接口同样支持，另支持 `page` / `pageSize`）。

## 已撤回线索的处置

撤回同意（`consentRevokedAt` 非空）后：

1. **不计入**有效留资、首触留资、已注册与注册转化率；
2. 在汇总、按渠道、按渠道 × 活动、按日趋势中**单独返回 `revoked` 计数**，便于运营看到撤回规模；
3. **不出现在最近线索列表**：撤回事务已清空 `phoneHash` / `phoneTail` / `promoUserId` 等字段，展示出来只剩空值，且与「不计入有效留资」保持一致。

因此：`有效留资 + 已撤回 = 区间内 `lead_source` 全部行数`。

## 隐私边界

- 列表只返回 `phoneTail`（后四位）与脱敏后的 `leadId`（首尾各 4 位，中间 `****`）；
- **不查询、不返回** `phoneHash`、`phoneEnc`、`consentIp`、`consentUserAgent`，也不返回 `promoUserId`（只给 `registered: boolean`）；
- 不提供导出，不实现号码解密（`reveal-phone` 不在本次范围）；
- 服务端挑选响应字段，而不是展开数据库行，避免后续加列时把敏感字段带出。

## 性能与索引

聚合全部在 SQL 中完成（`GROUP BY` + `SUM(CASE ...)`），不把明细拉进内存；明细列表分页查询并限制 `pageSize ≤ 100`。

新增迁移 `20261216140000_ai_growth_lead_roi_index.ts`，建立覆盖索引：

```sql
ALTER TABLE lead_source
  ADD INDEX idx_lead_source_roi_time
    (createdAt, consentRevokedAt, channel, campaignId, firstTouch, promoUserId);
```

依据：

- 三个聚合查询都以 `createdAt` 自然日范围扫描为入口；
- 已撤回行必须与有效行**同批扫描**（要单独计数），因此 `consentRevokedAt` 不能做前导列；
- 索引覆盖聚合所需的全部列，范围扫描与分组只读索引不回表；
- 列表查询同为 `createdAt` 范围 + 倒序，可复用该索引最左前缀。

## 测试

- `apps/api/src/controllers/__tests__/leadRoi.controller.test.ts`：默认 30 天区间、聚合数值与转化率、按日补零、筛选透传、非法区间 400、列表脱敏与敏感字段断言、分页上限。
- `apps/api/src/routes/__tests__/leadRoi.routes.test.ts`：真实 `requireManager` 链路上的 401 / 403 / manager 200 / admin 200 与响应体敏感字段断言。
- `apps/api/src/__tests__/integration/leadRoi.integration.test.ts`（`RUN_DB_INTEGRATION=1`）：真实 MySQL 构造线索，验证留资/首触/注册/撤回计数、区间外排除、渠道筛选、按日趋势、列表排除已撤回，并断言 ROI 覆盖索引已建立。

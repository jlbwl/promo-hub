# P2 排期清单与迭代计划

日期：2026-12-04
来源：2026-12-04 全局代码审查（P0=0，P1=2 已修复推送，P2=9 本清单处理）。
原则：够用不超配——只做收益明确、改动小的项；明确记录「不做」的决策与理由。

## 排期总览

| 顺序 | 事项 | 位置 | 决策 | 理由 |
|-|-|-|-|-|
| 1 | 宽限期令牌跳过 Admin 单设备校验 | `middleware/auth.ts:604-666` | **做** | 约 60s 的单设备绕过窗口，安全类，改动 5 行 |
| 2 | `accountStatusCache` 无上限不清理 | `middleware/auth.ts:141` | **做** | 长期运行内存膨胀，加上限+过期清扫即可 |
| 3 | `withTransaction` 回滚异常掩盖原始错误 | `db.ts:139-152` | **做** | 排障需要真实原因，改动小 |
| 4 | 调度 tick 无防重入 | `services/ReferralService.ts:1121-1179` | **做** | 单任务卡超 1h 会与前一轮重叠，加运行标志位 |
| 5 | 等级维护两次全表扫合并为一次 | `services/LevelService.ts` | **做** | fraud_check + level_recalc 每用户重复统计，合并扫描即减半；保留两个独立入口供管理端手动触发 |
| 6 | DatabaseService 遗留写方法死代码 | `services/DatabaseService.ts` | **做** | 唯一消费者 ProductService 已用 no-op stub，删除误调用路径 |
| 7 | `runObserveCheck` 批量 IN 优化 | `services/ReferralService.ts:1078-1101` | **不做** | 每日一次后台任务、200/batch 点查成本极低；批量 SQL 的窗口近似会引入新复杂度，收益/成本比低 |
| 8 | 令牌迁移 httpOnly cookie | 前端三端 | **不做** | 需跨三端改鉴权链路，当前 XSS 纵深（DOMPurify 双兜底）已到位；列入未来安全专项 |
| 9 | `computeLevelStats` 批量 GROUP BY | `data/referral.ts` | **不做** | 第 5 项合并后每日一次 O(N) 点查，万级用户内可接受；到十万级再评估 |

## 实施说明

- 1-4 为独立小改，互不影响；5、6 互不依赖。
- 每项均补最小验证：能单测的单测，不能单测的（db.ts 回滚、调度防重入）走类型检查 + 全量回归。
- 提交分组：鉴权两项一个 commit；基础设施三项一个 commit；等级合并一个 commit。

---

## 执行记录（2026-12-04 已实施）

按建议顺序完成第 1-6 项，第 7-9 项记录为「不做」：

| 项 | 实施内容 | 验证 |
|-|-|-|
| 1 宽限期 admin 校验 | `auth.ts` 宽限期返回前补 `ADMIN_ACTIVE_TOKEN` 比对，被顶号即清理拒绝 | 新增 adminGraceWindow 2 条用例（含 iat 跨秒顶号场景） |
| 2 状态缓存限容 | `ACCOUNT_STATUS_CACHE_MAX`（1 万）+ 过期清扫 + 最旧淘汰 | 纯内存管理不改鉴权语义，tsc + 全量回归 |
| 3 回滚保真 | `withTransaction` rollback 失败只记录不掩盖原始错误 | tsc + 全量回归 |
| 4 调度防重入 | tick 加运行标志位，超时未完成的轮次跳过 | tsc + ReferralService 回归 |
| 5 等级合并扫描 | 新增 `runLevelMaintenance`（job key `level_maintenance`），调度器改调合并入口；fraud_check/level_recalc 独立入口保留供管理端手动触发 | 新增 3 条用例：stats 每用户仅一次、无等级配置只跑风控、开关关闭跳过 |
| 6 死代码清理 | DatabaseService 删除 write* 方法；ProductService stub 同步去掉 no-op 写属性 | tsc + ProductService 回归 |

提交：`d5501ec`（鉴权组）→ `38de32f`（基础设施组）→ `87c2a15`（性能组）。
全量验证：`tsc --noEmit` 通过；API 110 文件 / 1153 用例全部通过，无回归。

### 不做的三项（决策记录）

- **7 observe_check 批量 IN**：每日一次后台任务、200/batch 点查成本极低；批量 SQL 的窗口近似引入新复杂度，不做。
- **8 令牌迁移 httpOnly cookie**：需跨三端改鉴权链路；当前 XSS 纵深已到位，列入未来安全专项。
- **9 computeLevelStats 批量 GROUP BY**：第 5 项合并后每日一次 O(N) 点查，万级用户内可接受；到十万级再评估。

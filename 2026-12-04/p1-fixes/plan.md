# P1 修复变更方案：Redis 锁误释放 + 产品列表静默降级

日期：2026-12-04
范围：`apps/api` 后端，两处独立修复，无 schema 变更、不引入新依赖、不改变接口契约。
前置结论来源：2026-12-04 全局代码审查（P1-1 redisLock、P1-2 getProductsPaginated 静默降级）。

---

## P1-1：Redis 锁释放语义修复

### 位置

- `apps/api/src/utils/redisLock.ts:40-51`（`withRedisLock`）
- 配套改动：`apps/api/src/services/cache/CacheService.ts`（新增一个原子释放方法）

### 问题回顾

1. **误删他人锁**：`finally { await cache.delete(key) }` 无条件删键。临界区执行超过 TTL（默认 15s）时锁已自动过期，其他进程可重新获取；此时原持锁者的 delete 会删掉**新持锁者**的锁，导致两个进程同时进入临界区。
2. **静默无锁降级**：重试（40×50ms ≈ 2s）耗尽后直接无锁执行，无任何告警。当前下单去重等场景依赖数据库唯一索引兜底，资金安全不受影响，但「锁失效」这一事件完全不可观测。

### 修复思路（最小改动）

**步骤 1：锁携带唯一持锁标识**

- 抢锁时写入 `randomUUID()` 生成的 token 作为锁值（替换现在的固定值 `1`）。
- 该 token 只在 `withRedisLock` 内部生成与持有，不向外暴露，调用方签名不变。

**步骤 2：CacheService 新增「比对后删除」的释放方法**

- 新增 `releaseIfMatch(key, expectedValue): Promise<boolean>`：
  - Redis 可用时：用一段内联 Lua（`GET` 比对相等才 `DEL`）保证原子性；node-redis `client.eval` 现成能力，不引依赖。
  - 内存降级模式：单进程内先读值比对、相等再删，天然原子。
- `withRedisLock` 的 finally 改为调用 `releaseIfMatch(key, token)`；返回 false 时打 warn 日志（说明锁已易主或已过期，属于需要观测的异常信号）。

**步骤 3：降级执行可观测**

- 重试耗尽退化为无锁执行前，加一条 `logger.warn`（带锁 key、重试次数），不改变「兜底执行」的既有行为契约（避免影响下单链路可用性），只补齐可观测性。

### 不改的部分

- 不重构成 Redlock/多实例锁，不改变 TTL/重试参数默认值，不要求调用方改造。符合「够用不超配」。

### 验证要点

| 编号 | 验证项 | 方法 | 预期 |
|-|-|-|-|
| V1-1 | 锁超时后不误删新持锁者 | 单测：持锁 A，TTL 过期（用小 TTL 或 mock 时间），B 抢到锁，随后触发 A 的 finally 释放 | B 的锁仍存在，`releaseIfMatch` 返回 false，有 warn 日志 |
| V1-2 | 正常持锁释放 | 单测：抢锁 → 执行任务 → 释放 | 键被删除，后续可立即再次抢锁 |
| V1-3 | 内存降级模式同样安全 | 单测：Redis 不可用时重复 V1-1 场景 | 行为一致，比对失败不删键 |
| V1-4 | 降级执行有告警 | 单测：锁被占且永不释放，耗尽重试 | 任务仍执行（行为不变），且产生一条 warn 日志 |
| V1-5 | 回归：下单幂等 | 跑现有订单 dedupe / compoundDedupe 相关用例 | 全部通过，并发重复点击仍只产生一单 |
| V1-6 | Redis 实集成 | 本地起 Redis，并发 20 个同 key 请求压测 `withRedisLock` | 无并发重入，无锁残留（TTL 到期后键消失） |

---

## P1-2：产品列表查询禁止生产静默降级

### 位置

- `apps/api/src/data/product.ts:354-424`（`getProductsPaginated` 的 catch 分支）

### 问题回顾

`getProductsPaginated` 捕获**任何**数据库错误后静默降级到 data-memory 文件存储：整表 products + orders 读入内存、在内存里重做过滤/排序/分页。生产环境后果：

1. 瞬时 DB 故障时返回陈旧/错误数据，前端无感知（接口照常 200）；
2. 故障被掩盖，仅一条 error 日志，监控无法基于接口状态告警；
3. 大表场景降级路径有内存放大风险。

### 修复思路（最小改动）

**步骤 1：降级路径加环境门禁**

- 在 catch 分支入口判断 `process.env.NODE_ENV`：
  - `production`：不再进入 data-memory 降级，记录 error 日志（保留现有日志），直接向上抛出原始错误，由全局 `errorHandler` 统一返回 5xx。
  - 非 production：保留现有降级行为（本地开发无 MySQL 时可用，不改变开发体验）。
- 判断方式与 `db.ts:23` 的 `isDev` 口径保持一致，不新增配置项。

**步骤 2：确认降级路径的唯一调用方**

- `getProductsPaginated` 的调用方（产品列表/经理端产品管理）对 5xx 的耐受性：列表页展示失败属可接受的正确行为（好过展示错数据）。前端无需改动，现有错误提示即可覆盖。

**步骤 3：补一条告警级日志**

- 生产分支抛错前的日志保持 `logger.error`（现有），建议 meta 中带上 `fallback: 'disabled_prod'` 标记，便于检索此类事件。不产生新日志渠道。

### 不改的部分

- 不删除 data-memory 降级代码本身（开发/测试仍依赖）；不动降级路径内的排序/过滤逻辑；不引入熔断器、重试等新机制。

### 验证要点

| 编号 | 验证项 | 方法 | 预期 |
|-|-|-|-|
| V2-1 | 生产模式 DB 异常直接抛错 | 单测：`NODE_ENV=production`，mock query 抛错 | 抛出的错误向上传递（不被吞），不进入 data-memory |
| V2-2 | 生产模式接口返回 5xx | 集成测试：断库或 mock 失败后请求产品列表接口 | HTTP 5xx，响应体为统一错误格式，无产品数据 |
| V2-3 | 非生产模式行为不变 | 单测：`NODE_ENV=test`/dev，mock query 抛错 | 仍返回 data-memory 降级结果（与现状一致） |
| V2-4 | 错误日志含标记 | 单测捕获日志 | error 日志含 `fallback: 'disabled_prod'` |
| V2-5 | 回归：正常路径 | 跑现有产品列表/分页/分类筛选用例 | 全部通过（正常 DB 路径零改动） |
| V2-6 | 手工验证 | 本地 staging 停库后请求产品列表 | 前端展示错误提示而非陈旧数据；日志可检索到本次事件 |

---

## 发布计划

1. 两个修复互相独立，可同 PR 也可拆两个 PR，建议同一次发版。
2. 无数据库迁移、无依赖变更、无配置新增；灰度策略沿用常规发布即可。
3. 发布后观察点：
   - `releaseIfMatch` 返回 false 的 warn 日志（预期偶发，高频说明临界区普遍超时，需回头查 TTL 设置）；
   - 生产环境产品列表 5xx（预期为零或仅在真实 DB 故障时出现，出现即代表降级掩盖被正确阻断）。

## 回滚

两处均为单文件/双文件改动，回滚即 revert 对应 commit，无数据兼容性问题。

---

## 执行记录（2026-12-04 已实施）

- **P1-1**：`apps/api/src/services/cache/CacheService.ts` 新增 `releaseIfMatch`（Redis Lua 原子比对删除 / 内存模式比对删除）；`apps/api/src/utils/redisLock.ts` 锁值改为随机 UUID token，释放走 `releaseIfMatch`，易主失败与降级执行均打 warn 日志。
- **P1-2**：`apps/api/src/data/product.ts` catch 分支加 `NODE_ENV` 门禁，production 直接抛错，日志带 `fallback: disabled_prod | memory` 标记。与方案的一处有意偏差：环境判断在 catch 内运行时求值（非模块级常量），语义一致但可被单测覆盖。
- **新增测试**：`apps/api/src/utils/__tests__/redisLock.test.ts`（4 条，覆盖 V1-1/V1-2/V1-3/V1-4）；`apps/api/src/data/__tests__/product.test.ts` 新增降级门禁 describe（覆盖 V2-1/V2-3/V2-4）。
- **验证结果**：`tsc --noEmit` 通过；API 全量测试 109 文件 / 1148 用例全部通过，无回归（2 个集成测试文件按既有约定 skip）。V2-2/V2-5/V2-6（接口 5xx、回归、手工断库验证）建议在 staging 部署后补做。

### staging 验证结果（2026-12-04 本机实测）

- **V2-2 通过**：`NODE_ENV=production` 启动（DB 置空模拟运行时查询失败），`GET /products` 返回 **HTTP 500**，响应体为统一错误格式 `{"code":500,"message":"服务器内部错误","data":null}`，无陈旧数据。
- **V2-6 通过（生产侧）**：同一进程日志可检索到 `[产品查询] 数据库错误` 且 meta 含 `"fallback": "disabled_prod"`，事件可观测。附注：生产启动期的 DB 连通性校验（含 `.env` 指向的隧道不可达时拒绝启动）也实测有效。
- **对照组（V2-3 手工复核）**：`NODE_ENV=development` 同场景 `GET /products` 返回 **HTTP 200** 空列表（降级路径仍可用），日志标记 `"fallback": "memory"`。
- **V2-5 通过**：产品链路回归（data/product、ProductService、productPriceMask、productFields）4 文件 61 用例全部通过；此前 API 全量 1148 用例无回归。
- 两个验证进程均已关闭，无后台残留。

---

## 归档附录：移动端日期选择器高频闪动（2026-12-04）

### 问题清单（真机实测现象）

| # | 位置 | 现象 |
|-|-|-|
| 1 | 佣金核销筛选抽屉 —— 生成开始 / 生成结束日期 | 点击日期选择器后面板高频闪动 |
| 2 | 佣金管理筛选 —— 审核开始 / 审核结束日期 | 同上，两处均闪 |
| 3 | 其它多处移动端筛选页 | 同类日期选择器普遍闪动 |

（第一轮修复后实测：佣金核销"生成开始"不再闪，"生成结束"仍闪；佣金管理两个审核日期仍闪 → 据此锁定第二轮根因。）

### 根因分析（Element Plus 2.13.7 源码级）

- EP 的 `usePopper` 内部已**强制追加** `{name:'applyStyles', enabled:false}`；面板样式实际经由 `stateUpdater`（write phase modifier，`requires:["computeStyles"]`）写入 Vue ref，再由 `usePopperContentDOM` 的 `contentStyle=[{zIndex}, styles.popper, popperStyle]` 绑定回面板。因此**第一轮修复（commit `95d7abe`，仅禁 `applyStyles`）是空操作**。
- 真正的振荡源是 **`flip` modifier**：面板按锚点定位超出视口时在 top/bottom 间反复翻转，ResizeObserver 又触发 `update()`，形成高频循环。
- popperOptions 合并链（popperjs v2 `mergeByName`，同名后者覆盖）：`buildPopperOptions(props,[arrow,eventListeners])` → `genModifiers`(offset/preventOverflow/flip/computeStyles) + arrow + eventListeners + **`popperOptions.modifiers`（业务侧最后追加，可覆盖同名）**——这保证了我们的禁用项最终生效。

### 修复方案（commit `d5dfa1a`）

- 改动文件：`apps/admin/src/components/MobileDateRangeField.vue`（单文件，移动端日期区间选择组件）。
- 在 `popperOptions.modifiers` 中禁用 `flip`、`preventOverflow`、`eventListeners`；**保留 `computeStyles`**（EP 的 `stateUpdater` 依赖它；其输出固定且被组件 CSS `!important` 覆盖，不会引起闪动）。
- 不引新依赖、不改其它页面；备选兜底方案（未启用）：弃用 popper 定位，改 teleported CSS-only 日历弹层。

### 验证记录

- 静态验证：ESLint 0 error；admin 全量 32 文件 263 用例通过；`vite build` 成功。
- CI：GitHub Actions run `47238179662`（手动 `gh workflow run deploy.yml --ref main` 触发，push 事件当时未自动触发）四阶段全部 success，已部署生产。
- **真机实测（2026-12-04 通过）**：佣金核销"生成结束"、佣金管理"审核开始/结束"三处均不再闪动，用户确认修复生效。

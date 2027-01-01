# 测试说明

## 一、测试框架与命令

项目使用 **Vitest**（单元 / 组件测试）与 **Playwright**（E2E，本地使用）。

```bash
pnpm test                  # 构建 shared 后运行 Vitest
pnpm test:coverage         # 同上，并输出覆盖率（阈值门禁见第二节）
pnpm test:e2e              # Playwright（需要已启动的页面）
pnpm test:e2e:full         # 准备测试库 + 种子数据后跑完整 E2E
pnpm test:migration-smoke  # 空库全量迁移 + 关键 JOIN 冒烟（需要独立测试库）
RUN_DB_INTEGRATION=1 npx vitest run apps/api/src/__tests__/integration  # 财务域真实库集成测试
```

## 二、覆盖范围与当前水位

覆盖率范围由 `vitest.config.ts` 的 `coverage.include` 决定，当前包含：

服务端 / 共享层

- `packages/shared/src/types/**`
- `packages/shared/src/utils/**`
- `apps/api/src/utils/**`
- `apps/api/src/services/**`
- `apps/api/src/data/**`
- `apps/api/src/controllers/**`
- `apps/api/src/middleware/**`（2027-01-01 纳入度量）

前端三端页面层（`apps/{admin,manager,user}/src`，2027-01-01 纳入度量）

- `components/**`、`views/**`、`composables/**`、`layouts/**`、`router/**`

**不在统计范围**（不计入下面数字，也不代表没有测试）：三端 `main.ts` / `App.vue` 等入口文件、`styles/`、`apps/user/src/utils/**`、`apps/api/src/routes/**`、`apps/api/src/config/**`，以及 `tests/e2e`、`tests/settlement`、`apps/api/src/__tests__/integration`（后三者由 Playwright / 真实库测试单独覆盖）。其中 `apps/api/src/routes/**` 的鉴权档位由 D3 的路由鉴权快照用例守（见第四节），不依赖覆盖率。

2027-01-01 实测（同一份测试、只改统计范围）：

| 指标 | 纳入前（仅服务端/共享） | 纳入后（+ middleware + 前端页面层） | 门禁阈值 |
| --- | --- | --- | --- |
| 语句 Statements | 66.49% | 58.03% | 56% |
| 分支 Branches | 56.57% | 50.45% | 48% |
| 函数 Functions | 69.12% | 47.78% | 46% |
| 行 Lines | 67.80% | 58.97% | 56% |

新纳入部分的自身水位：`middleware/**` 语句 77.71%；三端页面层整体语句 49.61%（`components/**` 78.63%、`composables/**` 78.01%、`layouts+router` 50.39%、**`views/**` 45.26% 是主要缺口**）。

阈值配置在 `vitest.config.ts` 的 `coverage.thresholds`，低于任一阈值时 `pnpm test:coverage` 失败。本次纳入新目录后全局水位必然下降，因此阈值按「新实测水位 − 2 点」重设为 56 / 48 / 46 / 56，**先保证口径真实、门禁不假红**；此后阈值只允许上调、不允许下调，补测抬高水位后同步上调。

**两个文件因插桩解析失败被排除**（v8 provider 对未覆盖文件重映射时报 `Failed to parse ... Excluding it from coverage`，不影响流程但会打印错误）：`apps/manager/src/router/index.ts`、`apps/user/src/views/profile/components/UserHeader.vue`。它们当前不计入分母，列为观察项；确认原因后应修复或显式写进 `coverage.exclude`。

**PR 变更行覆盖率**：CI 的 `diff-coverage` 作业读取覆盖率产物，只统计本次 PR 新增的可执行语句，低于 50% 时阻断合并；纯文档/样式改动不参与判定。脚本位置：`scripts/ci/diff-coverage.mjs`。该作业的 git diff 过滤只有 `*.ts` / `*.tsx`，因此新增纳入的 `apps/api/src/middleware/**` 改动会参与判定，`.vue` 改动仍不参与。

**关键文件下限（D 批新增，2027-01-01）**：全局阈值只能守住「整体不塌」，资金核心文件掉到 30% 也可能被高水位文件盖住。因此对 C 批拆分出来的三个结算实现文件单独设**语句覆盖率 ≥55%** 的下限，实现为 `scripts/ci/key-file-coverage.mjs`，并接在 `pnpm test:coverage` 之后（CI 质量门第 5 步跑的就是它，因此自动阻塞）：

| 文件 | 职责 | D2 补测前 | D2 补测后 |
| --- | --- | --- | --- |
| `apps/api/src/services/settlement/SettlementBatchWriter.ts` | 写侧：建批、登记付款、平台复核、经理撤销 | 61.4% | 61.4%（已有用例守住） |
| `apps/api/src/services/settlement/SettlementPayout.ts` | 读侧与打款：批次/明细读取、打款登记、到账确认、凭证、导出、平台应付聚合 | 48.0% | 99.4% |
| `apps/api/src/services/settlement/TeamTailSettlement.ts` | 尾款侧：预览/生成/确认/打款/退回/调整/批量/导出 | 76.7% | 76.7% |

同一批补测（D2）还填了此前 0% 的控制器：`settlement.controller` 25.3% → 82.7%、`stats.controller` 0% → 98.2%、`category.controller` 0% → 100%。

- 脚本同时校验「文件是否还在报告里」：文件掉出 `coverage.include` 会判失败，不会因为「没统计＝0/0」被当成满分；
- 下限只允许上调；新增资金核心文件（如佣金、平台应收）时应加入同一份 `KEY_FILES` 清单。

> 历史文档中「总覆盖 93.44%」是早期仅统计少量工具函数时的口径，已不再适用；请以本文件与 CI 实测为准。

## 三、质量门（CI 与部署共用）

`.github/workflows/quality-gate.yml` 的 `quality` 作业是**唯一质量门**，`ci.yml` 的 `quality-check` 与 `deploy.yml` 的 `quality` 都 `uses` 它，依次执行：

1. `pnpm install --frozen-lockfile`
2. `pnpm audit --prod --audit-level=high`（生产依赖漏洞，high 及以上阻断）
3. `pnpm type-check`
4. `pnpm lint`（`--max-warnings 452`：452 即当前实测警告数，也是硬上限，出现第 453 条即失败）
5. `pnpm test:coverage`（全局阈值 56 / 48 / 46 / 56，口径见第二节；同一命令末尾追加 `scripts/ci/key-file-coverage.mjs` 校验结算三文件语句 ≥55%）
6. `pnpm test:migration-smoke`（**阻塞**：MySQL 8.0 service 上的空库全量迁移 + 关键 JOIN 冒烟）
7. `RUN_DB_INTEGRATION=1 vitest run apps/api/src/__tests__/integration/settlementBatch.integration.test.ts`（**阻塞**：核心结算真实库用例）
8. Playwright Chromium + `tests/settlement` 全量（**阻塞**：结算前端 E2E）

**Lint 棘轮**：每清理一批警告，就把 `package.json` 中 `--max-warnings` 同步下调到新的实测值（`.githooks/pre-commit` 里的同值也要一起改），**上限只降不升**；新增代码必须先清理自己引入的警告，不能靠调高上限通过。

> 唯一一次上抬：D 批（2027-01-01）新增复杂度过闸规则后，上限由 336 抬到 452（+116 条全部来自新规则，不含任何既有规则放宽），见下方「复杂度门禁」。

**复杂度门禁**（D 批新增，2027-01-01）：`apps/api/src/{services,data,controllers,utils}/**/*.ts` 与 `apps/{admin,manager,user}/src/views/**/*.{ts,vue}` 开启四条上限，全部为 `warn`（先度量、后收紧），实测新增 116 条：

| 规则 | 阈值 | 新增警告 | 主要分布（生产代码 / 测试代码） |
| --- | --- | --- | --- |
| `complexity` | 20 | 52 | api/controllers 10、api/data 15、api/services 11、api/utils 13、views 2（全在生产代码）/ 测试代码 1 |
| `max-lines-per-function` | 200 | 57 | 生产代码 21（views 15、data 5、services 1）/ 测试代码 36（`describe` 巨块为主） |
| `max-params` | 6 | 7 | api/services 5（其中 AiWorkbenchService 3 处）、api/data 1、api/utils 1（生产 5 / 测试 2） |
| `max-depth` | 5 | 0 | 当前无函数嵌套超过 5 层 |
| 合计 | — | **116** | 生产代码 77 / 测试代码 39 |

清理顺序建议：先按目录把生产代码的 `complexity` 降到 0（`api/data` 与 `api/utils` 是大头），再把对应目录的 `complexity` 从 `warn` 升 `error`，最后处理 `views` 的 `max-lines-per-function`（`composables` 拆分已在进行中）。

**Lint 覆盖面现状**（2027-01-01，D 批后）：

- 全局警告 452 条、0 error：既有 336 条（`vue/*` 风格项与 `no-console` 存量为主）+ D 批复杂度四条规则新增 116 条；
- `no-unused-vars` / `@typescript-eslint/no-unused-vars`：**前端三端、`packages/shared` 与 `apps/api/src` 均已开启为 error**，新增代码留下未使用变量直接阻断；剩余存量只在 `apps/api/migrations`（16 处）与 `scripts/test-api.js:27`，仍为 off，按目录清理完一个就放开一个；
- `scripts/` 已从 `ignores` 移除，纳入「语法 + 基础规则」校验（此前整体忽略，连语法错误都发现不了）。脚本的 console 输出即其日志、且存在存量，因此 `scripts/` 内关闭 `no-console`（223 处）、`@typescript-eslint/no-explicit-any`（5 处，`scripts/migrate-passwords.ts`）、`no-unused-vars`（1 处）——这三个数字是存量登记，不允许再涨；
- 唯一例外：`scripts/diagnose-employees.js` 首行为空行、shebang 落在第 2 行，ESLint 报 `'#!' can only be used at the start of a file`。该文件当前从校验中排除（见 `eslint.config.js` 注释），修掉首行空行后必须立即删除该 exclude。

**阻断链路**：`ci.yml` 的 `build` 依赖 `quality-check`；`deploy.yml` 的 `build` 依赖 `quality`，`deploy` 依赖 `build`。因此第 6~8 步任一失败时，构建与发布都不会继续（不是「只让 CI 变红」的观察项）。

## 四、E2E 与真实库测试现状

- Playwright 用例位于 `tests/e2e/` 与 `tests/settlement/`，Vitest 显式排除这两类目录；
- **路由鉴权快照**（D3，`apps/api/src/routes/__tests__/authSnapshot.test.ts`）：遍历 Express 运行时路由表（含 `router.use(subRouter)` 下钻），共 234 条「方法 + 路径」路由：207 条非公开路由必须挂 `requireAdmin` / `requireManager` / `requireAuth` / `requireUser` / `requireFullManager` / `attachUser` 之一，27 条公开端点必须在白名单里逐条写明理由（如访客凭分享链接下单、一次性代维护票据、商品与宣传资料只读）。判定用中间件引用同一性而非函数名，改内部实现不会假通过；结算与平台应收共 46 条资金路由额外做「路由 → 档位」快照，`requireAdmin`/`requireManager` 被误换会直接失败；同时校验白名单无过期条目、鉴权档位分布与基线一致。该用例在 `pnpm test`（`test:coverage` 同样先跑全量）内执行，属阻塞项；
- 结算前端用例（`tests/settlement` 全量 15 条）已进入质量门并阻塞发布：管理端批次列表/筛选/复核通过/驳回/打款到账/部分打款与超额拦截/导出对账，经理端建批与登记付款/撤批入口，移动端 375/320 勾选、底部操作区、详情与弹层。用例自带 Mock 路由，只依赖本地 dev server，不连后端与数据库；失败直接阻断，不设非阻塞开关，也不允许用放宽断言或 skip 凑绿；
- `ci.yml` 仍保留两个**观察项**（均非阻塞）：
  - `db-integration`：跑 `apps/api/src/__tests__/integration` 全量，用于尽早发现结算之外的集成用例漂移；
  - `e2e-smoke`：线上只读冒烟（三端页面、登录表单、API 健康）；
- 已从 `ci.yml` 移除与质量门重复的 `migration-smoke` / `e2e-settlement` 独立作业，避免两处各跑一套、口径不一致；
- `apps/api` 的单元测试大量 mock 了 `db`，验证的是 SQL 组装与业务分支，**不验证真实 MySQL 上的行为**；
- 真实库验证依赖两类测试，全部使用本地独立测试库，不连接生产库：
  - `scripts/e2e/migration-smoke.ts`：空库全量迁移 + 5 条关键 JOIN 冒烟（**已在质量门阻塞执行**）；
  - `scripts/e2e/migration-rehearsal.ts`：`SNAPSHOT_SQL=/path/to/prod-sanitized.sql pnpm test:migration-rehearsal`，在临时库回放「生产脱敏快照 + 待执行迁移」，验证迁移在接近真实数据的环境可执行；只允许本机测试库，默认自动删除临时库；
  - `apps/api/src/__tests__/integration/settlementBatch.integration.test.ts`：批次全生命周期、经理撤销、并发入批、并发建批发号唯一性、往期挂账抵扣（**已在质量门阻塞执行**）；
- **迁移命名规范**：新增迁移一律使用 14 位时间戳前缀（`YYYYMMDDHHmmss_描述.ts`），历史数字前缀（`0000`~`0049`）已被 `knex_migrations` 记录，不得重命名；CI 会校验新增迁移命名，并禁止在迁移目录之外新增 `ALTER/DROP/TRUNCATE TABLE`；
- 集成测试默认跳过，需显式设置 `RUN_DB_INTEGRATION=1`；连接可用 `TEST_DB_HOST` / `TEST_DB_PORT` / `TEST_DB_USER` / `TEST_DB_PASSWORD` / `TEST_DB_NAME` 覆盖，默认只指向本机 `127.0.0.1:3306`，测试结束自动删除测试库。

## 五、已知盲区（后续补齐方向）

1. 财务域服务覆盖率偏低（结算三文件已设 55% 下限并达标，佣金、类目、经理服务仍未设下限）；
2. `apps/api/src/__tests__/integration` 里结算之外的集成用例（佣金、平台应收、线索 ROI 等）仍是 CI 观察项，未阻塞发布；
3. 前端页面层已纳入度量但水位低：`views/**` 语句 45.26%（函数 33.93%），是拉低全局数字的主因；`layouts/`、`router/` 基本只被间接覆盖，补测优先从管理端/经理端结算与客户、产品等视图入口开始；
4. `apps/api/migrations` 未使用变量 16 处尚未清理，清理前该目录的 `no-unused-vars` 只能保持 off（`apps/api/src` 已于 D 批清零并放开为 error）；
5. `scripts/diagnose-employees.js` 因 shebang 不在首行被排除在校验外（同时 Node 也无法直接执行），属待修项；
6. `apps/manager/src/router/index.ts`、`apps/user/src/views/profile/components/UserHeader.vue` 因插桩解析失败暂未计入覆盖率分母；
7. 前端用户可见的故障路径（分页失败、竞态、上传限制差异）依赖人工走查；
8. 请求边界仍有未校验的类型断言（D 批只收口了鉴权缓存与 CacheService 两个解析点）：`req.body as` 43 处、`as unknown as` 19 处、`JSON.parse` 43 处（统计口径：`apps/` + `packages/` 非测试文件）。缓存读取新增代码请用 `cache.getAs(key, guard)` / `cache.getAndDeleteAs(key, guard)`；`get<T>` / `getAndDelete<T>` 保留给结构由写入侧自证的既有调用点，不再扩大使用。

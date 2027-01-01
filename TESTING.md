# 测试说明

## 一、测试框架与命令

项目使用 **Vitest**（单元 / 组件测试）与 **Playwright**（E2E，本地使用）。

```bash
pnpm test                  # 构建 shared 后运行 Vitest
pnpm test:coverage         # 同上，并输出覆盖率（带 50% 阈值门禁）
pnpm test:e2e              # Playwright（需要已启动的页面）
pnpm test:e2e:full         # 准备测试库 + 种子数据后跑完整 E2E
pnpm test:migration-smoke  # 空库全量迁移 + 关键 JOIN 冒烟（需要独立测试库）
RUN_DB_INTEGRATION=1 npx vitest run apps/api/src/__tests__/integration  # 财务域真实库集成测试
```

## 二、覆盖范围与当前水位

覆盖率只统计 `vitest.config.ts` 中 `coverage.include` 列出的范围：

- `packages/shared/src/types/**`
- `packages/shared/src/utils/**`
- `apps/api/src/utils/**`
- `apps/api/src/services/**`
- `apps/api/src/data/**`
- `apps/api/src/controllers/**`

**不在统计范围**（因此不计入下面的数字，也不代表没有测试）：

- `apps/api/src/middleware/**`
- 三个前端的 `views/`、`components/`、`stores/` 等

2026-12-02 实测（纳入 `data/`、`controllers/` 后）：

| 指标 | 实测 | 门禁阈值 |
| --- | --- | --- |
| 语句 Statements | 54.60% | 50% |
| 分支 Branches | 46.54% | 42% |
| 函数 Functions | 54.88% | 51% |
| 行 Lines | 55.86% | 51% |

阈值配置在 `vitest.config.ts` 的 `coverage.thresholds`，低于任一阈值时 `pnpm test:coverage` 失败。阈值按实测水位保留 3–5 点缓冲，后续补测后按季度上调。

**PR 变更行覆盖率**：CI 的 `diff-coverage` 作业读取覆盖率产物，只统计本次 PR 新增的可执行语句，低于 50% 时阻断合并；纯文档/样式改动不参与判定。脚本位置：`scripts/ci/diff-coverage.mjs`。

> 历史文档中「总覆盖 93.44%」是早期仅统计少量工具函数时的口径，已不再适用；请以本文件与 CI 实测为准。

## 三、质量门（CI 与部署共用）

`.github/workflows/quality-gate.yml` 的 `quality` 作业是**唯一质量门**，`ci.yml` 的 `quality-check` 与 `deploy.yml` 的 `quality` 都 `uses` 它，依次执行：

1. `pnpm install --frozen-lockfile`
2. `pnpm audit --prod --audit-level=high`（生产依赖漏洞，high 及以上阻断）
3. `pnpm type-check`
4. `pnpm lint`（`--max-warnings 459`：当前警告数即为**基线上限**，CI 只要出现第 460 条就失败）
5. `pnpm test:coverage`（含 50% 覆盖率阈值）
6. `pnpm test:migration-smoke`（**阻塞**：MySQL 8.0 service 上的空库全量迁移 + 关键 JOIN 冒烟）
7. `RUN_DB_INTEGRATION=1 vitest run apps/api/src/__tests__/integration/settlementBatch.integration.test.ts`（**阻塞**：核心结算真实库用例）
8. Playwright Chromium + `tests/settlement` 全量（**阻塞**：结算前端 E2E）

**Lint 棘轮**：每清理一批警告，就把 `package.json` 中 `--max-warnings` 同步下调到新的实测值，只允许下降、不允许上升；新增代码必须先清理自己引入的警告，不能靠调高上限通过。

**阻断链路**：`ci.yml` 的 `build` 依赖 `quality-check`；`deploy.yml` 的 `build` 依赖 `quality`，`deploy` 依赖 `build`。因此第 6~8 步任一失败时，构建与发布都不会继续（不是「只让 CI 变红」的观察项）。

## 四、E2E 与真实库测试现状

- Playwright 用例位于 `tests/e2e/` 与 `tests/settlement/`，Vitest 显式排除这两类目录；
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

1. 财务域服务覆盖率偏低（结算、佣金、类目、经理服务）；
2. `apps/api/src/__tests__/integration` 里结算之外的集成用例（佣金、平台应收、线索 ROI 等）仍是 CI 观察项，未阻塞发布；
3. `middleware/` 与前端各端页面层尚未纳入覆盖率度量；
4. 前端用户可见的故障路径（分页失败、竞态、上传限制差异）依赖人工走查。

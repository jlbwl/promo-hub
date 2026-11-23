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

**不在统计范围**（因此不计入下面的数字，也不代表没有测试）：

- `apps/api/src/controllers/**`、`apps/api/src/middleware/**`、`apps/api/src/data/**`
- 三个前端的 `views/`、`components/`、`stores/` 等

2026-11-23 实测（151 个测试文件、1495 个用例全部通过）：

| 指标 | 实测 | 门禁阈值 |
| --- | --- | --- |
| 语句 Statements | 57.26% | 50% |
| 分支 Branches | 50.28% | 50% |
| 函数 Functions | 61.01% | 50% |
| 行 Lines | 59.93% | 50% |

阈值配置在 `vitest.config.ts` 的 `coverage.thresholds`，低于任一阈值时 `pnpm test:coverage` 失败。后续补齐真实库集成测试后逐步上调。

> 历史文档中「总覆盖 93.44%」是早期仅统计少量工具函数时的口径，已不再适用；请以本文件与 CI 实测为准。

## 三、质量门（CI）

`.github/workflows/ci.yml` 的 `quality-check` 依次执行：

1. `pnpm install --frozen-lockfile`
2. `pnpm audit --prod --audit-level=high`（生产依赖漏洞，high 及以上阻断）
3. `pnpm type-check`
4. `pnpm lint`（`--max-warnings 558` 基线，只允许下降不允许上升）
5. `pnpm test:coverage`（含 50% 覆盖率阈值）

部署工作流 `deploy.yml` 额外执行同一套质量门后才构建发布。

## 四、E2E 与真实库测试现状

- Playwright 用例位于 `tests/e2e/` 与 `tests/settlement/`，Vitest 显式排除这两类目录；
- E2E 目前**不在 CI 中运行**，属于发布前人工验证手段；
- `apps/api` 的单元测试大量 mock 了 `db`，验证的是 SQL 组装与业务分支，**不验证真实 MySQL 上的行为**；
- 真实库验证依赖两类测试，全部使用本地独立测试库，不连接生产库：
  - `scripts/e2e/migration-smoke.ts`：空库全量迁移 + 5 条关键 JOIN 冒烟；
  - `apps/api/src/__tests__/integration/settlementBatch.integration.test.ts`：批次全生命周期、经理撤销、并发入批、往期挂账抵扣；
- 集成测试默认跳过，需显式设置 `RUN_DB_INTEGRATION=1`；连接可用 `TEST_DB_HOST` / `TEST_DB_PORT` / `TEST_DB_USER` / `TEST_DB_PASSWORD` / `TEST_DB_NAME` 覆盖，默认只指向本机 `127.0.0.1:3306`，测试结束自动删除测试库。

## 五、已知盲区（后续补齐方向）

1. 财务域服务覆盖率偏低（结算、佣金、类目、经理服务）；
2. 迁移链的可运行性只在独立测试库验证，CI 尚未自动执行；
3. controllers / middleware / data 层没有覆盖率度量；
4. 前端用户可见的故障路径（分页失败、竞态、上传限制差异）依赖人工走查。

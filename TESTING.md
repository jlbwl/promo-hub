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

2026-11-23 实测（151 个测试文件、1500 通过 / 5 跳过）：

| 指标 | 实测 | 门禁阈值 |
| --- | --- | --- |
| 语句 Statements | 57.47% | 50% |
| 分支 Branches | 50.41% | 50% |
| 函数 Functions | 62.21% | 50% |
| 行 Lines | 60.13% | 50% |

阈值配置在 `vitest.config.ts` 的 `coverage.thresholds`，低于任一阈值时 `pnpm test:coverage` 失败。

**覆盖率棘轮目标**：阈值当前维持 50% 起步，此后**每季度上调 5 个百分点**，直到 70%（50% → 55% → 60% → 65% → 70%）。每次上调必须同时满足：CI 实测值高于新阈值且留有余量，避免门禁变成 flaky 来源。补测优先级：**结算域**（`SettlementService`、`data/settlement`）与**佣金域**（`CommissionSettlementService`、团队尾款结算）优先，其次再考虑把 `controllers/`、`middleware/`、`data/` 纳入统计范围。

> 历史文档中「总覆盖 93.44%」是早期仅统计少量工具函数时的口径，已不再适用；请以本文件与 CI 实测为准。

## 三、质量门（CI）

`.github/workflows/ci.yml` 的 `quality-check` 依次执行：

1. `pnpm install --frozen-lockfile`
2. `pnpm audit --prod --audit-level=high`（生产依赖漏洞，high 及以上阻断）
3. `pnpm type-check`
4. `pnpm lint`（`--max-warnings 557`：当前警告数即为**基线上限**，CI 只要出现第 558 条就失败）
5. `pnpm test:coverage`（含 50% 覆盖率阈值）

**Lint 棘轮**：每清理一批警告，就把 `package.json` 中 `--max-warnings` 同步下调到新的实测值，只允许下降、不允许上升；新增代码必须先清理自己引入的警告，不能靠调高上限通过。

部署工作流 `deploy.yml` 额外执行同一套质量门后才构建发布。

## 四、E2E 与真实库测试现状

- Playwright 用例位于 `tests/e2e/` 与 `tests/settlement/`，Vitest 显式排除这两类目录；
- CI 中 E2E 按「核心 / 冒烟」分层，均为独立作业、默认不阻塞发布：
  - `e2e-settlement`：结算核心 6 条用例（批次复核/驳回、登记打款 → 到账确认、重复入批提示、移动端勾选与底部操作区、生成批次弹层滚动），默认 `continue-on-error`；
  - `e2e-smoke`：线上只读冒烟（三端页面、登录表单、API 健康），保持非阻塞；
  - `db-integration`：真实库集成测试与空库迁移冒烟，保持非阻塞；
- **阻塞开关**：仓库 `Settings → Secrets and variables → Actions → Variables` 新增 `E2E_BLOCKING=true` 后，`e2e-settlement` 作业转为阻塞；未设置或为 `false` 时保持非阻塞。转阻塞标准是**连续 10 次 CI 全绿、无 flaky**，**2026-11-30 之后再评估**切换，本轮不提前转阻塞；
- `apps/api` 的单元测试大量 mock 了 `db`，验证的是 SQL 组装与业务分支，**不验证真实 MySQL 上的行为**；
- 真实库验证依赖两类测试，全部使用本地独立测试库，不连接生产库：
  - `scripts/e2e/migration-smoke.ts`：空库全量迁移 + 5 条关键 JOIN 冒烟；
  - `apps/api/src/__tests__/integration/settlementBatch.integration.test.ts`：批次全生命周期、经理撤销、并发入批、并发建批发号唯一性、往期挂账抵扣；
- 集成测试默认跳过，需显式设置 `RUN_DB_INTEGRATION=1`；连接可用 `TEST_DB_HOST` / `TEST_DB_PORT` / `TEST_DB_USER` / `TEST_DB_PASSWORD` / `TEST_DB_NAME` 覆盖，默认只指向本机 `127.0.0.1:3306`，测试结束自动删除测试库。

## 五、已知盲区（后续补齐方向）

1. 财务域服务覆盖率偏低（结算、佣金、类目、经理服务）；
2. 迁移链的可运行性只在独立测试库验证，CI 尚未自动执行；
3. controllers / middleware / data 层没有覆盖率度量；
4. 前端用户可见的故障路径（分页失败、竞态、上传限制差异）依赖人工走查。

# Promo Hub - 业务推广管理系统

基于 Vue 3 + TypeScript + Vite 的推广管理系统，采用 pnpm Monorepo 架构，后端为 Node.js + Knex + MySQL。

## 📁 项目结构

```
├── apps/
│   ├── admin/          # 系统管理员后台 (Element Plus)
│   ├── manager/        # 渠道经理后台 (Element Plus)
│   ├── user/           # 用户端 (Vant 4)
│   └── api/            # 后端 API（Express + Knex + MySQL/Redis）
├── packages/
│   └── shared/         # 共享包（类型、工具函数、常量）
├── config/             # Nginx 模板与环境变量模板
├── scripts/            # 部署、迁移、E2E 等脚本
└── .github/workflows/  # CI/CD 配置
```

## 🚀 本地开发

```bash
# 安装依赖
pnpm install

# 生成各应用本地环境变量（按提示填写数据库等配置）
pnpm setup:env

# 启动开发服务器
pnpm dev:api        # 后端 API → http://localhost:3000
pnpm dev:admin      # 管理员后台 → http://localhost:3001
pnpm dev:manager    # 渠道经理后台 → http://localhost:3002
pnpm dev:user       # 用户端 → http://localhost:3003

# 构建
pnpm build
```

后端依赖 MySQL（生产为阿里云 RDS），Redis 为可选降级项；具体环境变量含义见 `DEPLOY.md` 第六节。

## 🧪 测试

```bash
pnpm test              # 单元/组件测试
pnpm test:coverage     # 覆盖率（阈值门禁：语句 56 / 分支 48 / 函数 46 / 行 56）
pnpm test:e2e          # Playwright E2E（本地，需要已启动的前端）
pnpm test:migration-smoke  # 空库全量迁移冒烟（需要独立测试库）
```

测试范围、覆盖率口径与已知盲区见 [TESTING.md](./TESTING.md)。

## 🔄 CI/CD 自动部署

**部署的唯一事实源是 [DEPLOY.md](./DEPLOY.md)**，本节只做概览；两者冲突时以 `DEPLOY.md` 为准。

### 真实部署架构

服务器上不做 `git pull` / `pnpm build`，只接收构建产物并按「原子发布」切换：

```
GitHub Actions 构建（admin / manager / user / api / shared）
  → 产物上传阿里云 OSS（deploy/{module}/{sha}.tar.gz）
  → ECS 用实例 RAM 角色从 OSS 内网下载（scripts/deploy-from-oss.sh）
  → scripts/deploy-remote.sh：
       组装 releases/<ts>_<sha>/ → 迁移前快照 → knex migrate:latest
       → canary 探活 → 原子切换 current 符号链接 → 启动/探活 API
       → 静态验收；任一步失败自动回滚到 releases/.previous
```

关键点：

- `current` 是指向 `releases/<ts>_<sha>` 的符号链接，是线上唯一入口；
- 数据库迁移只前进，失败时用 `backups/db/pre-migrate-*.sql.gz` 人工恢复；
- 静态资源、API（PM2 进程 `promo-api`，fork 单实例）、Nginx 反向代理均以 `current` 为准。

### 首次初始化服务器

在全新机器上以 root 执行（只做一次，幂等）：

```bash
scp scripts/setup-server.sh root@你的服务器IP:/tmp/
ssh root@你的服务器IP "bash /tmp/setup-server.sh"
```

脚本会安装 Nginx / Node 22 / PM2 / pm2-logrotate / cron，创建 `releases/`、`incoming/`、`deploy/`、`config/`、`backups/db/`、`data/uploads/` 目录基线，并在仓库模板可用时生成 Nginx 站点配置。详细前置条件、GitHub Secrets 与人工步骤见 [DEPLOY.md](./DEPLOY.md)。

### GitHub Secrets

部署工作流只使用 **CI Secrets**（服务器 SSH、OSS、域名/SSL 等，见 [DEPLOY.md](./DEPLOY.md) 第六节）。数据库、JWT、短信/OCR 等运行时配置存放在服务器 `current/api/.env`，由人工维护并在每次发布时自动继承，**不通过 GitHub Secrets 注入**；敏感信息不得提交到仓库。

### 访问地址

- 管理员后台：`https://www.jlbtg.cn/admin/`
- 渠道经理后台：`https://www.jlbtg.cn/manager/`
- 用户端：`https://www.jlbtg.cn/user/`（根路径 `/` 会 302 到 `/user/`）
- 健康检查：`https://www.jlbtg.cn/api/health`

### 回滚

```bash
cd /www/wwwroot/promo-hub
bash deploy/deploy-remote.sh --list
bash deploy/deploy-remote.sh --rollback            # 回到 .previous
bash deploy/deploy-remote.sh --rollback <release>  # 回到指定版本
```

## 🔧 环境变量

前端各应用通过 `config/environments/.env.frontend.*.template` 生成各自的 `apps/<app>/.env`，常用项：

```env
VITE_API_BASE_URL=/api
VITE_APP_TITLE=推广管理系统
```

后端使用 `apps/api/.env`（生产由部署链继承并校验），完整变量清单见 `DEPLOY.md`。

## 📚 文档索引

- [DEPLOY.md](./DEPLOY.md)：部署、迁移、回滚、健康检查（部署事实源）
- [TESTING.md](./TESTING.md)：测试范围、覆盖率口径与质量门
- [DEVELOPMENT_WORKFLOW.md](./DEVELOPMENT_WORKFLOW.md)：日常开发流程
- [docs/archive/](./docs/archive/)：历史设计与迁移文档（仅存档，不代表当前架构）
- [docs/contracts/](./docs/contracts/)：AI 获客系统 ↔ 放单系统内部接口契约（v1 定稿）
- [docs/运维/AI获客系统运维交接.md](./docs/运维/AI获客系统运维交接.md)：AI 获客系统运维交接（架构、部署拓扑、密钥、排障、回滚、数据保留）

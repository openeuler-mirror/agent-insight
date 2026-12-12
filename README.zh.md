# Agent Insight · 前后端重构

[English](README.md) · [安装部署](docs/zh/how-to/platform/deploy.md) · [设计方案](design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md) · [开发规则](docs/zh/how-to/platform/refactor-module-boundaries.md)

Agent Insight 用于观测 Agent 执行链路、评测任务结果、诊断问题和优化 Skill。本分支采用前后端分离架构。

## 安装部署

**[平台部署指南](docs/zh/how-to/platform/deploy.md)** · [镜像安装](docs/zh/how-to/platform/deploy.md#镜像安装) · [源码安装](docs/zh/how-to/platform/deploy.md#源码安装) · [离线安装](docs/zh/how-to/platform/deploy.md#离线导出和启动)

单机默认使用 SQLite。ClickHouse 必需，镜像部署可以通过 Compose 启动配套服务，源码部署需要提前准备。首次启动后，通过 `http://服务器IP:4311` 访问平台，初始管理员密码见部署环境文件中的 `PLATFORM_LOCAL_ACCOUNT_PASSWORD`。

[配置参考](docs/zh/reference/platform/configuration.md) · [升级与回滚](docs/zh/how-to/platform/upgrade-and-rollback.md) · [备份与恢复](docs/zh/how-to/platform/backup-and-restore.md)

## 开发入口

| 目录 | 内容 |
| --- | --- |
| `apps/` | Web 页面、服务端 REST 接口、设备客户端 |
| `packages/core/` | 观测、评测、诊断、优化、项目鉴权和基础能力。参见[观测服务](packages/core/observation/interfaces/trace-service.ts)和[设备命令](packages/core/foundation/device-commands/device-command-service.ts) |
| `extensions/` | 按模块和扩展类型登记的实现 |
| [example/](example/) | 运行订单查询示例，查看 Trace 和工具调用 |
| `deploy/`、`scripts/` | 镜像构建文件、部署配置模板及启动脚本 |
| `test/UT/`、`test/ST/` | 单元测试、系统测试和端到端场景 |
| `design/`、[docs/](docs/README.md) | 设计方案与使用、开发指南 |

在仓库根目录运行 `npm test` 执行分模块单测，运行 `npm run check:types` 检查 TypeScript 契约。隔离 PostgreSQL 和 ClickHouse 的系统验收命令见开发规则。

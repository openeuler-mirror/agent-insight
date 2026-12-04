# Agent Insight · 前后端重构

本分支用于逐步实现前后端分离。先从[主方案](design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md)了解调用关系，再按[模块接口与评审规则](docs/zh/how-to/platform/refactor-module-boundaries.md)添加代码。

| 目录 | 开发入口 |
| --- | --- |
| `apps/` | web 页面、server REST 接口层、设备侧 client |
| `packages/core/` | 观测、评测、诊断、优化、项目鉴权和 foundation。首批参考接口在[观测服务](packages/core/observation/interfaces/trace-service.ts)和[设备命令](packages/core/foundation/device-commands/device-command-service.ts)。 |
| `extensions/` | 按所属模块和扩展类型登记实现 |
| [example/](example/) | 可独立运行的示例应用，从一次订单查询体验 Trace 导入和工具调用查看。 |
| `deploy/`、`scripts/` | 镜像、部署配置与开发脚本的目标位置 |
| `test/UT/`、`test/ST/` | 模块单测与端到端场景 |
| `design/`、`docs/` | 设计方案与开发指南 |

在仓库根目录运行 `npm test` 执行分模块单测，运行 `npm run check:types` 检查 TypeScript 契约。隔离 PostgreSQL 和 ClickHouse 的系统验收命令见开发规则。

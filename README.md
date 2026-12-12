# Agent Insight · Frontend/backend refactor

[中文说明](README.zh.md) · [Installation](docs/en/how-to/platform/deploy.md) · [Design](design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md) · [Developer rules](docs/en/how-to/platform/refactor-module-boundaries.md)

Agent Insight helps you inspect Agent Traces, evaluate task results, diagnose failures and improve Skills. This branch separates the frontend and backend.

## Installation and deployment

**[Platform deployment guide](docs/en/how-to/platform/deploy.md)** · [Images](docs/en/how-to/platform/deploy.md#image-installation) · [Source](docs/en/how-to/platform/deploy.md#source-installation) · [Offline](docs/en/how-to/platform/deploy.md#offline-deployment)

Single-host deployments default to SQLite. ClickHouse is required. Compose can start it for image deployments. Provision it first for a source install. After startup open `http://SERVER-IP:4311` and find the initial admin password in `PLATFORM_LOCAL_ACCOUNT_PASSWORD` in the deployment environment file.

[Configuration](docs/en/reference/platform/configuration.md) · [Upgrade and rollback](docs/en/how-to/platform/upgrade-and-rollback.md) · [Backup and restore](docs/en/how-to/platform/backup-and-restore.md)

## Development

| Directory | Contents |
| --- | --- |
| `apps/` | Web UI, server REST endpoints and device client |
| `packages/core/` | Observation, evaluation, diagnosis, optimization, project access and shared services. See [Trace service](packages/core/observation/interfaces/trace-service.ts) and [device commands](packages/core/foundation/device-commands/device-command-service.ts) |
| `extensions/` | Implementations registered by module and extension type |
| [example/](example/) | Run an order query to inspect a Trace and its tool calls |
| `deploy/`, `scripts/` | Image definitions, deployment templates and startup scripts |
| `test/UT/`, `test/ST/` | Unit, system and end-to-end tests |
| `design/`, [docs/](docs/README.md) | Design documents, user guides and developer guides |

Run `npm test` for the modular unit suite and `npm run check:types` for TypeScript contracts. See the developer rules for system tests with isolated PostgreSQL and ClickHouse.

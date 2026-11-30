# Agent Insight · Frontend/backend refactor

[中文说明](README.zh.md) · [Design](design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md) · [Developer rules](docs/en/how-to/platform/refactor-module-boundaries.md)

This branch establishes the platform layout and TypeScript contracts. Build new features in `apps/`, `packages/core/` and `extensions/`. Unit and system tests belong in `test/UT/` and `test/ST/`.

Try the [example applications](example/) to generate a Trace locally and inspect it in Agent Insight.

Run `npm test` for the modular unit suite and `npm run check:types` for TypeScript contracts. See the developer rules for system tests with isolated PostgreSQL and ClickHouse.

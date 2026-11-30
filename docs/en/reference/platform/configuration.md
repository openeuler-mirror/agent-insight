---
title: "Runtime configuration"
description: "Runtime root, ports, database, models, and evaluation configuration entry points."
keywords: ["Agent Insight", "runtime configuration", "environment variables", "databases"]
changefreq: "monthly"
---

This reference covers common platform settings. Clients and the Evaluator are separate processes; the platform `.env` is not automatically applied to them. The installed version's `.env.example` is the complete configuration template. Do not assume historical variables are still supported.

## Files and precedence

The launch environment selects `AGENT_INSIGHT_HOME`, defaulting to the runtime user's `~/.agent-insight`; the platform then reads its `.env`. Set the root through the startup command, systemd, or Docker environment. A root's own `.env` cannot select itself.

For npm CLI startup, port precedence is `--port`, process `AGENT_INSIGHT_PORT`, runtime-root `.env`, then `3000`. Database connections belong to the Storage Core configuration; Web does not use `DATABASE_URL` as a legacy application database. Source `scripts/start.sh` preserves these explicit launch overrides too. Do not generalize this precedence to every setting or independent service.

`.env.example` is a template used to initialize missing runtime settings. Editing it does not update an existing runtime `.env`. Platform changes usually require restart; frontend build settings require rebuilding. Evaluation connection hot reload is described below.

## Core variables

| Variable | Purpose/default | Location and notes |
| --- | --- | --- |
| `AGENT_INSIGHT_HOME` | Runtime root, default `~/.agent-insight` | Launch environment; prefer an absolute path. Contains `.env` and `data/`, not necessarily the checkout |
| `AGENT_INSIGHT_PORT` | Platform HTTP port, default `3000` | Platform settings or process environment; integer `1`–`65535`, overridden by `--port` |
| `AGENT_INSIGHT_STORAGE_CORE_URL` | Required local Core HTTP origin | Transactional and ClickHouse connections belong to Core; see [Storage Core](./storage-core.md) |
| `AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE` | Private controller credential file | Server-only; must match Core `controller_key_file` |
| `DATABASE_URL` / `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` | Legacy database tooling | Explicit offline migration or isolated historical fixtures only; cannot enable single-database runtime storage |
| `AGENT_INSIGHT_CONFIG_DIR` | Benchmark configuration directory; empty uses installation `config/benchmark/` | Use an absolute override. This is not the runtime root and does not replace its `.env` |
| `NEXT_PUBLIC_URL_PREFIX` | Frontend URL prefix | Rebuild after changing it. Source startup uses the prefix recorded in the build to check page readiness. |

Removed `AGENT_INSIGHT_DATA_DIR` must become `AGENT_INSIGHT_HOME` while retaining the original root path. Removed generic `PORT` must become the platform or Evaluator-specific variable.

## Models and clients

Default models use consecutive `DEFAULT_MODEL_<N>_<FIELD>` groups starting at `1`. Reading later groups stops when a group lacks `NAME` or `PROVIDER`. Explicitly provide `BASE_URL` and `MODEL` rather than assuming every calling path chooses identical provider defaults. `API_KEY` may be empty, generating no default authentication header. Optional `PROTOCOL` is `openai-compatible` or `anthropic`; omission keeps legacy behavior. Optional `HEADERS` is a JSON object of custom headers, overriding same-name standard headers. Environment-defined models are read-only in the UI; users can add their own through [model registration, Chinese](../../../zh/how-to/platform/settings/model-registry.md).

See [client installation, Chinese](../../../zh/how-to/platform/settings/access-control.md) for addresses and Keys. Each client has its own environment. Do not share one runtime directory across machines or instances; use separate roots, databases, and ports.

## Built-in agent runtimes

Built-in platform features probe the deployment environment for agent runtimes. Executable lookup order is: explicit environment variable → bundled path under the installation root → `PATH`. An explicitly configured path that does not exist does not fall back to another source.

| Variable | Purpose/default | Location and notes |
| --- | --- | --- |
| `OPENCODE_BIN` | OpenCode executable path; empty searches `node_modules/.bin/opencode` under the installation root, then `PATH` | Platform settings or launch environment; container images usually point this at the bundled executable |
| `AGENT_RUNTIME_PI_BIN` | Pi executable path; empty searches `node_modules/.bin/pi` under the installation root, then `PATH` | This version only probes Pi; no execution adapter is provided yet |

The probe only reads files accessible to the service process; it does not call a model, install dependencies, or upgrade them. See [agent runtimes](agent-runtime.md) for the UI entry point and capability boundaries.

## Evaluation service and business settings

| Setting | Scope | Application |
| --- | --- | --- |
| `AGENT_INSIGHT_EVALUATOR_PORT` | Evaluator port or host mapping, default `3001` | Independent deployment setting; container-internal ports depend on its deployment file |
| `AGENT_INSIGHT_BENCHMARK_EVALUATOR_BASE_URL` | Platform connection to independent Evaluator, empty by default | Startup fallback; local example `http://127.0.0.1:3001` |
| `AGENT_INSIGHT_BENCHMARK_EVALUATOR_ALLOW_INSECURE_HTTP` | Allows non-loopback HTTP, default `true` | Relies on network isolation; `false` requires HTTPS outside loopback |
| `AGENT_INSIGHT_BENCHMARK_EXECUTOR_CALLBACK_BASE_URL` | Legacy local-executor callback override, empty by default | Otherwise derived from the request; not a substitute for Evaluator URL |
| `data/config/benchmark-evaluator.env` | Those three evaluation connection settings inside the runtime root | Can hot-reload without restarting the platform |
| `platform.yaml` / `platform.local.yaml` | Benchmark defaults and local overrides in the config directory | Source and auto-import settings; see the Benchmark deployment guide |

SWE-bench and ZSoft auto-import can be disabled separately through each `dataset.autoImport`. Legacy source environment variables do not replace current YAML configuration. See [Benchmark service deployment, Chinese](../../../zh/how-to/evaluation/benchmarks/deploy-services.md).

## Operations

- [FAQ, Chinese](../../../zh/how-to/platform/faq.md): paths, permissions, ports, and startup.
- [Backup and restore](../../how-to/platform/backup-and-restore.md): platform, external storage, and client scope.
- [Upgrade and rollback](../../how-to/platform/upgrade-and-rollback.md): schema synchronization and version pairing.

This page does not enumerate every collector, performance, or diagnostic parameter. Consult its feature guide and current template; omission here does not mean deprecation.

[中文权威版本](../../../zh/reference/platform/configuration.md)

Execution Profiles use `execution.profiles.<key>.backend/options` with explicit bindings. Supported backends validate their own settings; local uses native workspaces and client-default networking, while xGovernor validates its Docker requirements. Legacy flat Profiles retain xGovernor semantics. New explicit configurations do not inject an extra xGovernor Profile. Duplicate Benchmark/platform bindings and unknown fields are rejected. See the [Chinese guide](../../../zh/how-to/evaluation/benchmarks/deploy-services.md#执行-profile-的后端配置).


## Database configuration

The user-facing source is project config/storage.local.json. See the [field and installation guide](../../how-to/platform/storage-core.md#configure-external-databases-and-install). runtime.home selects application state; database connections are never inferred from legacy .env settings.

Set `"max_concurrent_requests": 96` at the top level of `config/storage.local.json` for 96 Core HTTP slots. Valid settings are integers from 1 to 256. Omitting the field selects 64. An invalid value produces a warning and selects 64 for this run, preserving the original file. Stop and restart Core/Web, then check `http.capacity` in the Core `GET /v1/health` response. Database pools are configured separately. See [Core request capacity](./storage-core.md#core-request-capacity-and-ingest-retries-021).

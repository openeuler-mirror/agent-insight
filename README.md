<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/logo-horizontal-dark.svg" />
    <img src="public/brand/logo-horizontal-light.svg" alt="Agent Insight" width="400" />
  </picture>
</p>

<p align="center">
  <strong>Observe, evaluate, diagnose, and improve Agent execution.</strong><br/>
  An open-source AgentOps platform for the Agent lifecycle.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" /></a>
  <a href="https://nodejs.org/"><img alt="Node" src="https://img.shields.io/badge/node-%3E%3D20.9.0-43853d.svg" /></a>
  <a href="https://gitcode.com/openJiuwen/agent-insight">Repository</a>
</p>

<p align="center">
  <a href="README.zh.md">简体中文</a> |
  <a href="README.md">English</a>
</p>

## Disclaimer

This product serves solely as a workflow orchestration tool and does not embed any AI model capabilities. When users integrate AI models for specific business scenarios, they shall bear full responsibility for compliance obligations under the EU AI Act and other relevant regulatory frameworks.

## Overview

Agent Insight is an open-source AgentOps platform that helps teams understand Agent execution, evaluate results, diagnose failures, and improve Skills using execution data. It brings observability, evaluation, diagnosis, optimization, and reliability workflows into a self-hosted application.

It integrates with multiple Agent platforms through native plugins, hooks, file collectors, or OTLP, depending on the platform. Steps that require model inference use model services configured by the user; Agent Insight does not include an AI model.

## Features

- **Execution tracing**: inspect Agent call trees, execution timelines, tool calls, and model interactions.
- **Evaluation**: run benchmark, result, trajectory, and reliability evaluations with built-in or custom evaluators.
- **Diagnosis**: investigate failures using execution evidence, deterministic checks, and user-configured model services.
- **Skill generation and optimization**: create Skills from user input or documents, manage versions, evaluate changes, and iterate on identified issues.
- **Reliability**: use Agent fault injection, anomaly detection, and recovery workflows to assess and improve behavior.
- **Multiple integrations**: connect supported Agent frameworks using their available collection mechanisms.
- **Self-hosted deployment**: deploy locally or on a server and control where execution data is stored.

## Architecture Overview

The platform has three main parts:

- **Agent integrations** collect execution data through native plugins, hooks, file collectors, or OTLP. Collection paths differ between platforms.
- **Application services** use Next.js, React, and TypeScript to provide the Web dashboard and APIs for tracing, evaluation, diagnosis, Skill generation, and optimization.
- **Data storage** uses Storage Core with one transactional database (PostgreSQL, openGauss or SQLite) and ClickHouse.

Model-dependent steps call user-configured external services. No AI model is embedded in the platform. See the [developer guide](docs/zh/explanation/platform/developer-index.md) for module and API details.

<p align="center">
  <img src="docs/images/architecture.en.png" alt="Agent Insight architecture" />
</p>

## Supported Platforms

| Agent platform                     | Collection method |
|:---------------------------------- |:----------------- |
| OpenCode                           | Native plugin     |
| Claude Code                        | OTLP              |
| Qwen Code                          | Hook collector    |
| QwenPaw                            | Hook plugin       |
| Hermes                             | Native plugin     |
| Trae IDE                           | VS Code extension |
| JiuwenSwarm                        | OTLP              |
| LangChain / LangGraph              | OTLP              |
| LlamaIndex                         | OTLP              |
| Dify (Workflow / Agent trajectory) | OTLP              |
| OpenClaw                           | OTLP              |
| Codex                              | Hook collector    |
| Pi Agent                           | Hook collector    |
| Qoder CN                           | Native plugin     |
| DeepSeek Harness                   | Native plugin     |
| xiaoO                              | Hook collector    |
| CodeAgent                          | OTLP              |
| AcTrail                            | OTLP              |
| WorkBuddy                          | File collector    |

## Quick Start

Use `bash scripts/deploy-docker.sh up` to run PostgreSQL, ClickHouse and the application. See the [deployment guide](docs/en/how-to/platform/deploy-docker.md) for independently hosted databases and source installations.

### 1. Install and start the server

For a local Node.js deployment, use Node.js 22 or later and an available port, normally `3000`. Check any additional runtime requirements reported by the dependencies for optional features.

**npm installation**

```bash
npx agent-insight install
```

The installer starts the platform and guides you through Agent integration. You can also manage the service with:

```bash
npx agent-insight start
npx agent-insight status
npx agent-insight logs
npx agent-insight stop --port 3000
```

**Installation from source**

```bash
git clone https://gitcode.com/openeuler/agent-insight.git
cd agent-insight
npm install

# Optional: build the Trae IDE collector extension.
(cd scripts/trae-collector && npm install && npm run build)

# Prepare a private configuration for the transactional store and ClickHouse.
# See docs/en/how-to/platform/storage-core.md for examples.
bash scripts/install.sh --config /absolute/path/storage.json
```

For development, use `bash scripts/develop_start.sh`. Stop a source installation with `bash scripts/stop.sh`.

**Docker deployment**

From the repository root, run `bash scripts/deploy-docker.sh up`. The default instance has PostgreSQL, ClickHouse and the application. Keep both database volumes, the application volume and the private instance directory together when backing up or upgrading. See the [Docker deployment guide](docs/en/how-to/platform/deploy-docker.md) for separate services and connection examples.

### 2. Open the dashboard and connect an Agent

Open `http://localhost:3000`. In the default standalone login mode, sign in with your email address; deployments configured for organization authentication use their configured login flow.

In **Installation Guide**, select your Agent platform and run the generated command on the machine or container where that Agent actually runs. A server running in Docker does not automatically configure an Agent on the host.

For OpenCode, the integration also installs the Agent RAS in-process plugin. You can install or update RAS separately with `npx agent-insight install-ras`.

### 3. Run a task and inspect its execution

Run a small task in the connected Agent, then open the execution list in Agent Insight and inspect the trace.

## Guided Workflow: Generate, Evaluate, and Optimize

1. **Configure a model**: register the external model service needed by generation, evaluation, or optimization workflows.
2. **Generate a Skill**: use the Skill workspace to describe a task or supply a document. Inspect and save the generated content.
3. **Evaluate**: configure a dataset and evaluators, run the task, and inspect execution details and evaluation results.
4. **Optimize**: select an existing Skill and use the findings to create an improved version. Re-run the same task or dataset to compare behavior.

Start with the [quick-start tutorial](docs/zh/tutorial/platform/01-quick-start.md) to connect a real Agent and inspect its first trace. See the [Chinese README](README.zh.md) for the longer illustrated walkthrough.

## Hands-On Tutorials: Trace → Diagnose → Fix → Evaluate → Optimize

The [hands-on tutorial series](docs/zh/hands-on/README.md) (currently in Chinese) follows a single mini-dev Skill — a 24-point game solver — from V0 to V2 through a complete loop: connect an Agent and observe its execution trace, run intelligent diagnosis on a trace that "looks fine", fix the Skill from the diagnosis findings and confirm the fix by comparing traces, design an evaluation that quantifies the delivery gap once the requirement is upgraded, and finally drive the platform's Skill optimization from a score of 0 to 100.

| # | Lesson | What you do |
| --- | --- | --- |
| 00 | [Environment setup](docs/zh/hands-on/00-environment-setup.md) | Install the server (npm / Docker), register a model, connect OpenCode, and capture the first trace |
| 01 | [Trace observability](docs/zh/hands-on/01-trace-observability.md) | Implement a simple requirement with mini-dev V0 and read the trace tree, token usage, and timing |
| 02 | [Intelligent diagnosis](docs/zh/hands-on/02-intelligent-diagnosis.md) | Diagnose the "looks normal" trace and review the findings, evidence, and recommendations |
| 03 | [Diagnosis-driven fix](docs/zh/hands-on/03-diagnosis-driven-fix.md) | Produce V1 from the findings, rerun the same task, compare old and new traces, and upload the Skill |
| 04 | [Evaluation design](docs/zh/hands-on/04-evaluation-driven-gap.md) | Upgrade the requirement, build an evaluation set with custom evaluators, and quantify the gap |
| 05 | [Skill optimization](docs/zh/hands-on/05-evaluation-driven-optimization.md) | Drive platform Skill optimization to V2, rerun under the same conditions, and go from 0 to 100 |

## Documentation

Start at the [documentation index](docs/README.md). Existing documentation is primarily Chinese; see the [English translation status](docs/en/README.md).

| Category | Contents |
| --- | --- |
| [Tutorials](docs/zh/tutorial/README.md) | Guided first tasks and complete examples |
| [Hands-on tutorials](docs/zh/hands-on/README.md) | Follow-along series covering the full loop, currently in Chinese |
| [How-to guides](docs/zh/how-to/README.md) | Installation, configuration, operation, and extension |
| [Reference](docs/zh/reference/README.md) | APIs, configuration, protocols, and data fields |
| [Explanation](docs/zh/explanation/README.md) | Concepts, architecture, and responsibility boundaries |
| [Agent RAS](docs/zh/explanation/reliability/agent-ras/README.md) / [Fault injection](docs/zh/explanation/reliability/agent-fault-injection/README.md) | Reliability documentation |
| [Internal designs](design/README.md) | Requirements, proposals, plans, and historical material |

## Project Lifecycle

Agent Insight is **actively developed and maintained**. The `master` branch is the main development branch for new features, bug fixes, and security fixes.

- **Version support.** By default, the project maintains only the latest official release. Bug fixes and security fixes are delivered in new official releases. Any extended support for older versions will be announced by the project.
- **End of support and upgrades.** When support for a version ends, the maintainers will list the affected versions, the end-of-support date, and the recommended upgrade target in the release notes or a repository announcement. See the [Upgrade and Rollback Guide](docs/en/how-to/platform/upgrade-and-rollback.md) before upgrading.
- **Reporting issues.** Use the project's issue tracker to report bugs, suggest features, and submit security fixes.

## Contributing

Contributions through bug reports, documentation, tests, and code are welcome.

Choose the CLA and contribution guide for the community receiving your PR: **sign the openEuler CLA when contributing to openEuler, or the openJiuwen CLA when contributing to openJiuwen.**

| Target community and repository                                          | CLA signing page                                                           | Community contribution guide                                                                    |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [openEuler/agent-insight](https://gitcode.com/openeuler/agent-insight)   | [openEuler CLA](https://clasign.osinfra.cn/sign/6983225bdcbb19710248ccf0)  | [openEuler contribution guide](https://www.openeuler.org/en/community/contribution/detail.html) |
| [openJiuwen/agent-insight](https://gitcode.com/openJiuwen/agent-insight) | [openJiuwen CLA](https://clasign.osinfra.cn/sign/68ee0908765718ad08bab9ee) | [openJiuwen contribution guide](https://gitcode.com/openJiuwen/community/blob/main/README.md)   |

1. Open an issue in the target community's repository with the version, reproduction steps, and sanitized logs. Discuss larger feature changes before implementing them.
2. Before contributing code, sign that community's CLA and read its contribution guide and this repository's [AGENTS.md](AGENTS.md).
3. Fork the target community's repository, create a working branch, make the change, update the relevant documentation, and run `npm run test`. Submit a PR to the same community's repository describing the purpose and validation results.

For focused checks, use `node scripts/test-suites.mjs --module evaluation --concurrency 2` in the same isolated environment required by the full suite. Modules are `observability`, `evaluation`, `skills` (including diagnosis and optimization), `reliability`, and `platform`. Repeat `--module` to combine modules, or add `--list` to print files. Run `--check` and update `test/suites.json` when adding, renaming, or removing tests; the full suite rejects missing, duplicate, or stale entries. Module checks include unit, contract, integration, and performance coverage and do not replace `npm run test` or the full PR gate. Real Benchmark E2E remains opt-in with `RUN_BENCHMARK_REAL_E2E=true`; disabled runs perform no Docker/OpenCode probes, and enabled probes have a 10-second limit. See the [Chinese development guide](docs/zh/how-to/platform/conventions-and-extension.md) for prerequisites.

Actions UT reports include the 20 slowest files, per-process CPU/RSS, visible cgroup CPU and memory limits, sampled memory peak, lifetime kernel peak and OOM deltas. Full sanitized file metrics are in the `e2e-result-ut` artifact as `ut-metrics.json`; unavailable values are not treated as zero. The Actions PR gate schedules eight test files at a time on the verified eight-core Runner through the phase `--ut-concurrency` option (`1..8`), while retaining the complete `npm test` entrypoint. Local and webhook execution keep their existing defaults. See the [Chinese E2E guide](test/e2e/README.md) for measurement scope.

After compilation, the UT job and all five E2E jobs become ready together with independent source and database state. Aggregation waits for every phase; Runner capacity may queue jobs. The workflow keeps a concurrency limit of one for separate PR or manual runs.

The eight-job PR gate includes five named E2E cases: account/model/client setup; OpenCode execution and Trace collection; Skill generation, dataset evaluation and optimized release; existing-Trace evaluation, diagnosis and Skill optimization; and fault injection, interception and recovery. After the trusted `PR Result Comment` workflow is merged into `master`, it scans PR gate runs from the last 24 hours every five minutes, includes open and merged PRs, skips closed unmerged PRs, and updates one bot comment with the tested commit, stage results, UT counts, case modes, failures and run links. Queueing may delay publication. The writer runs only trusted `master` code; fork tests keep read-only permissions. Run it manually on `master` with optional `pr_number` / `run_id`, or `dry_run=true` to preview without posting; manual recovery also supports merged PRs. Reports must match the execution start, artifact and phase timestamps as well as the platform run attempt; legacy reports without an attempt are accepted only for the first attempt. The schedule keeps running until disabled. Global discovery is bounded to 2,000 records; it still processes collected candidates and reports SCAN_INCOMPLETE at the limit. Use pr_number for manual recovery beyond that boundary. Post-merge reporting requires the repository setting that permits comments after merging; disabled repositories are skipped with an explicit reason. See the [Chinese E2E guide](test/e2e/README.md#pr-结果自动评论) for details.

## Open-source License

Agent Insight is licensed under [Apache-2.0](LICENSE). The original MIT copyright and permission notice is retained in [LICENSE-MIT-Historical](LICENSE-MIT-Historical) for historical code.

Independently licensed components retain their own terms. See [Third_Party_Open_Source_Software_Notice.txt](Third_Party_Open_Source_Software_Notice.txt) and the [license materials](licenses/INDEX.txt) for dependency versions, notices, license texts, and source references.

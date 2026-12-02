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

## Install With Your AI Assistant (Recommended)

Skip the manual setup: copy the prompt below into your coding agent (Claude Code, Codex, OpenCode, …). It installs the platform, connects the agents on this machine, and tells you how to open it.

```text
Install Agent Insight on this machine and connect the agents I use. Run the commands yourself.
1. Read the "Supported Platforms" table in https://raw.gitcode.com/openeuler/agent-insight/raw/master/README.md to see which agents Agent Insight supports and their install names, then match them against what is installed here (include yourself).
2. In an empty directory (for example ~/agent-insight), run npx agent-insight install --frameworks <matched names, comma-separated>. A failed "步骤 5" (adding skills) at the end can be ignored. If it reports "Invalid framework list", correct the names with the accepted values listed in docs/zh/how-to/platform/qa.md and retry; follow that page's troubleshooting for any other failure (it is in Chinese).
3. Check that it works, then tell me how to open and use it.
```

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
- **Data storage** uses Prisma and database adapters to manage execution records and task data. Local SQLite is the default; see the developer guide for other database configurations.

Model-dependent steps call user-configured external services. No AI model is embedded in the platform. See the [developer guide](docs/zh/explanation/platform/developer-index.md) for module and API details.

<p align="center">
  <img src="docs/images/architecture.en.png" alt="Agent Insight architecture" />
</p>

### Agent Insight in the openJiuwen Architecture

Agent Insight provides observability, evaluation, diagnosis, and optimization in openJiuwen. Its position is highlighted in the lower right of the architecture diagram.

<p align="center">
  <img src="docs/images/openjiuwen-architecture.png" alt="openJiuwen architecture with Agent Insight highlighted in the lower right" />
</p>

## Supported Platforms

| Agent platform | Collection method |
|:---------------|:------------------|
| OpenCode | Native plugin |
| Claude Code | OTLP |
| Qwen Code | Hook collector |
| QwenPaw | Hook plugin |
| Hermes | Native plugin |
| Trae IDE | VS Code extension |
| JiuwenSwarm | OTLP |
| LangChain / LangGraph | OTLP |
| LlamaIndex | OTLP |
| Dify (Workflow / Agent trajectory) | OTLP |
| OpenClaw | OTLP |
| Codex | Hook collector |
| Pi Agent | Hook collector |
| Qoder CN | Native plugin |
| DeepSeek Harness | Native plugin |
| xiaoO | Hook collector |
| CodeAgent | OTLP |
| AcTrail | OTLP |
| WorkBuddy | File collector |

## Quick Start

### 1. Install and start the server

For a local Node.js deployment, use Node.js 20.9 or later and an available port, normally `3000`. Check any additional runtime requirements reported by the dependencies for optional features.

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

# Start the service from the repository root.
bash scripts/start.sh
```

For development, use `bash scripts/develop_start.sh`. Stop a source installation with `bash scripts/stop.sh`.

**Docker deployment**

```bash
docker pull karaggagent/agent-insight:latest
mkdir -p ~/.agent-insight/data
chmod -R 777 ~/.agent-insight

docker run -d \
  --name agent-insight \
  --restart unless-stopped \
  -p 3000:3000 \
  -v ~/.agent-insight:/data/agent-insight \
  karaggagent/agent-insight:latest
```

Use a fixed published image tag when you need a repeatable deployment. Keep the mounted data directory when upgrading. See the [deployment guide](docs/zh/tutorial/platform/01-quick-start.md) for offline images, mounting source code, and troubleshooting.

### 2. Open the dashboard and connect an Agent

Open `http://localhost:3000`. In the default standalone login mode, sign in with your email address; deployments configured for organization authentication use their configured login flow.

In **Installation Guide**, select your Agent platform and run the generated command on the machine or container where that Agent actually runs. A server running in Docker does not automatically configure an Agent on the host.

For OpenCode, the integration also installs the Agent RAS in-process plugin. You can install or update RAS separately with `npx agent-insight install-ras`.

### 3. Run a task and inspect its execution

Run a small task in the connected Agent, then open the execution list in Agent Insight and inspect the trace. The default source/npm data directory is `~/.agent-insight/data`, including `witty_insight.db`; the Docker mount above preserves the equivalent data outside the container.

## Guided Workflow: Generate, Evaluate, and Optimize

1. **Configure a model**: register the external model service needed by generation, evaluation, or optimization workflows.
2. **Generate a Skill**: use the Skill workspace to describe a task or supply a document. Inspect and save the generated content.
3. **Evaluate**: configure a dataset and evaluators, run the task, and inspect execution details and evaluation results.
4. **Optimize**: select an existing Skill and use the findings to create an improved version. Re-run the same task or dataset to compare behavior.

Start with the [quick-start tutorial](docs/zh/tutorial/platform/01-quick-start.md) to connect a real Agent and inspect its first trace. See the [Chinese README](README.zh.md) for the longer illustrated walkthrough.

## Documentation

Start at the [documentation index](docs/README.md). Existing documentation is primarily Chinese; see the [English translation status](docs/en/README.md).

| Category | Contents |
| --- | --- |
| [Tutorials](docs/zh/tutorial/README.md) | Guided first tasks and complete examples |
| [How-to guides](docs/zh/how-to/README.md) | Installation, configuration, operation, and extension |
| [Reference](docs/zh/reference/README.md) | APIs, configuration, protocols, and data fields |
| [Explanation](docs/zh/explanation/README.md) | Concepts, architecture, and responsibility boundaries |
| [Agent RAS](docs/zh/explanation/reliability/agent-ras/README.md) / [Fault injection](docs/zh/explanation/reliability/agent-fault-injection/README.md) | Reliability documentation |
| [Internal designs](design/README.md) | Requirements, proposals, plans, and historical material |

## Contributing

Contributions through bug reports, documentation, tests, and code are welcome.

Choose the CLA and contribution guide for the community receiving your PR: **sign the openEuler CLA when contributing to openEuler, or the openJiuwen CLA when contributing to openJiuwen.**

| Target community and repository | CLA signing page | Community contribution guide |
| --- | --- | --- |
| [openEuler/agent-insight](https://gitcode.com/openeuler/agent-insight) | [openEuler CLA](https://clasign.osinfra.cn/sign/6983225bdcbb19710248ccf0) | [openEuler contribution guide](https://www.openeuler.org/en/community/contribution/detail.html) |
| [openJiuwen/agent-insight](https://gitcode.com/openJiuwen/agent-insight) | [openJiuwen CLA](https://clasign.osinfra.cn/sign/68ee0908765718ad08bab9ee) | [openJiuwen contribution guide](https://gitcode.com/openJiuwen/community/blob/main/README.md) |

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

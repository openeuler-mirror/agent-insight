<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/logo-horizontal-dark.svg" />
    <img src="apps/web/public/brand/logo-horizontal-light.svg" alt="Agent Insight" width="400" />
  </picture>
</p>

<p align="center">
  <strong>Observe, evaluate, diagnose, and improve Agent execution.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" /></a>
  <a href="https://nodejs.org/"><img alt="Node" src="https://img.shields.io/badge/node-%3E%3D22.13.0-43853d.svg" /></a>
  <a href="https://gitcode.com/openeuler/agent-insight"><img src="https://img.shields.io/badge/repo-gitcode-1f7ae0.svg" alt="Repo" /></a>
  <a href="https://gitcode.com/openeuler/agent-insight"><img alt="AtomGit G-Star" src="https://gitcode.com/openeuler/agent-insight/star/badge.svg?style=flat-square"></a>
</p>

<p align="center">
  <a href="README.zh.md">简体中文</a> |
  <a href="README.md">English</a>
</p>

## Overview

As agents are deployed at scale, their reliability directly affects business continuity and user experience. When execution is hard to trace and teams lack quantitative reliability metrics and continuous monitoring, declines in quality can go unnoticed. When failures occur, developers need to identify the cause, fix the defect, and run regression tests to verify the fix.

**Agent Insight** is an open-source agent reliability platform that brings observation → evaluation → diagnosis → optimization into a continuous workflow. It helps teams observe, measure, and govern agent behavior in production. Teams can see how agents execute tasks, evaluate quality across multiple dimensions, diagnose failures accurately, and keep services running reliably. Ongoing validation helps teams verify and build on each improvement.

<p align="center"><img src="docs/images/reliability-loop.en.png" alt="Reliability Loop" /></p>

## Features

- 🔭Observe · model requests, tool and Skill calls, subagent activity, and anomalies reported by supported frameworks.

- 🛠️Evaluate agent outputs, execution traces, and reliability, and run benchmarks. Score existing traces or rerun tasks on supported devices, then compare results using built-in or custom evaluators.

- 🧠Diagnose failures by correlating execution traces, runtime context, and anomaly events. Review the evidence behind each finding.

- 🔁Optimize Skills by generating draft changes from diagnostic findings, reviewing file diffs, and rerunning the original cases and comparing experiment results.

- 🔌Connect JiuwenSwarm, xiaoO, OpenCode, DeepSeek Harness, and other agent frameworks and tools through plugins, hooks, or OTLP.

- 🏠Deploy locally or on your own server, from source or with containers. Features that require model inference use a model service you configure.

  <p align="center"><img src="docs/images/logic-arch.en.png" alt="Agent Insight Logic Architecture" /></p>

## Architecture Overview

Agent Insight separates the web frontend from the backend. The frontend serves the web console and forwards requests to the backend REST API, which calls Core services. Agent collectors report execution traces over OTLP. Device clients receive tasks over WebSocket, execute them locally, and report progress and results over the same connection.

<p align="center"><img src="docs/images/impl-arch.en.png" alt="Agent Insight Implementation Architecture" /></p>

## Supported Platforms

| Installation page option                                                                                        | How to connect                                                      |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| OpenCode, Claude Code, CodeAgent, OpenClaw, Hermes, xiaoO, JiuwenSwarm                                          | Install the selected collector where the Agent runs                 |
| Qoder CN, Trae IDE, AcTrail, Pi Agent, Qwen Code, Codex, DeepSeek Harness, QwenPaw, MCTS (xGovernor), WorkBuddy | Follow the framework’s plugin, hook or session capture instructions |
| Dify                                                                                                            | Configure native OTLP                                               |
| LangChain / LangGraph, LlamaIndex, AutoGen                                                                      | Select one framework and follow its Python setup                    |

Check [Client Installation](docs/en/how-to/platform/client-install.md) for packages on your OS. Some integrations only collect traces. The experiment wizard shows which Agents can run on connected devices.

[Framework checklist](docs/en/how-to/observability/collectors.md)

## Quick Start

You can [deploy manually](#manual-deployment) or [install with your AI assistant](#install-with-your-ai-assistant). Both options cover server setup, Agent integration, and trace verification.

### Manual deployment

#### 1. Install and start the server

From this branch’s repository root, choose one method. See [deployment](docs/en/how-to/platform/deploy.md) for prebuilt images and offline installation.

**Container images.** With Docker, Compose v2, Buildx and Python 3, build matching API, Web and verifier images locally. The API gets control of the deployment Docker daemon through its socket to start grading containers on demand. On ARM64, replace all occurrences of `amd64` with `arm64`. Unless you supply an external ClickHouse URL, Compose starts ClickHouse alongside the platform.

```bash
bash scripts/build-images.sh amd64 --version demo --load-only
AGENT_INSIGHT_API_IMAGE=agent-insight-api:demo-amd64 \
AGENT_INSIGHT_WEB_IMAGE=agent-insight-web:demo-amd64 \
EVALUATION_HARBOR_VERIFIER_IMAGE="agent-insight-verifier:$(python3 -IB deploy/images/verifier_version.py)-amd64" \
bash scripts/start-image.sh
```

**Source.** Prepare Node.js 22.13+, npm, Bash, Python 3.11+, pip and a running ClickHouse server. The default URL is `http://127.0.0.1:8123`. Install ClickHouse separately.

Source startup checks the server Harbor grading API and dataset export command. It reuses a compatible installation or installs Harbor using uv or Python 3.12 with venv and pip. Startup stops if setup fails.

Source startup skips verifier image builds. The API pulls missing images from the [default Huawei Cloud SWR repository](extensions/evaluation/benchmarks/harbor/verifier-image.json) using the verifier version and API architecture. To use another repository or a local image, set [`EVALUATION_HARBOR_VERIFIER_IMAGE`](docs/en/how-to/platform/deploy.md#prepare-the-verifier-image) in the deployment directory’s `.env`.

```bash
bash scripts/start-source.sh
```

**Stopping the server.** Press Ctrl+C in the source startup terminal. For containers, use Compose `stop` with the same deployment directory and environment file. See [backup and restore](docs/en/how-to/platform/backup-and-restore.md). Preserve the volumes.

> **Docker requirements for experiments**
> - **Server** — Ordinary experiments, grading recorded traces or Skill experiments, and additional Benchmark evaluators require a running Docker daemon. Give the API access to Docker and [prepare the verifier image](docs/en/how-to/platform/deploy.md#prepare-the-verifier-image). This also applies to source deployments.
> - **Execution device** — Running a [Harbor Benchmark](docs/en/how-to/platform/harbor-benchmark.md) also requires Docker on the device. Collecting traces or generating answers locally for ordinary experiments does not.

#### 2. Open the dashboard and connect an Agent

Open `http://SERVER-IP:4311` at an address the Agent can reach. On first launch the scripts prepare `.env` in the deployment directory. The default administrator is `admin`. Find the initial password in `PLATFORM_LOCAL_ACCOUNT_PASSWORD` and keep this file private.

<p align="center"><img src="docs/images/login.en.png" alt="Account sign-in" width="680" /></p>

Sign in as the user who should own the traces. Under **Configuration → Client Installation**, select **OpenCode**. Copy the command and run it as the user who runs OpenCode, inside the same environment. On Linux and macOS the standard command also installs the resident client and requires Node.js 20.3+. The credential is hidden below.

![OpenCode installer](docs/images/install.en.png)

#### 3. Run a task and inspect its execution

Restart the Agent with its configured model. Run `opencode run 'Calculate 37 * 3 - 8. Return only the integer.'` Open **Runtime Observability → Trace Analysis**, search by task text, and check for `103`. The [order walkthrough](docs/en/tutorial/order-workflow.md) adds a Skill to the same calculation.

![Find the order traces](docs/images/trace.en.png)
![Inspect the Skill and tool calls](docs/images/trace-detail.en.png)

### Install with your AI assistant

Copy this prompt into a coding assistant that can run local commands, such as Claude Code, Codex, or OpenCode.

```text
Install Agent Insight locally and connect the agents I use. Run the commands yourself.
1. Read Quick Start and Supported Platforms in https://raw.gitcode.com/openeuler/agent-insight/raw/master/README.md. Check existing deployments, prerequisites and supported agents on this machine, including yourself. Reuse any existing service and preserve its configuration and data.
2. For a new installation, check out master from the official repository into an empty directory. Follow docs/en/how-to/platform/deploy.md from that revision and choose one deployment method that meets the prerequisites. Pause when I need to sign in. Then follow docs/en/how-to/platform/client-install.md and run the commands from Client Installation in each agent's environment. Keep passwords, keys and commands containing credentials out of your reply.
3. Verify dashboard access and check a small, non-sensitive task in the trace viewer. Tell me the dashboard URL, which integrations you verified and which steps remain. Use the same guides to troubleshoot failures.
```

## Guided Workflow: Generate, Evaluate, and Optimize

### Register a model

Open **Configuration → Model Registry → New Model**, choose a provider, enter the model name, endpoint and credentials, then select **Test & Save**. This configures platform analysis. OpenCode uses its own model on the device.

![Model connection configuration](docs/images/model-config.en.png)

### Generate a Skill

Under **Configuration → Skill Management**, upload or generate a Skill. Try “Create an order lookup Skill. Ask for a missing order ID and never invent a shipping status.” Review `SKILL.md` and scripts before saving and publishing.

### Analyze a Skill

1. Open [Static compliance analysis](docs/en/how-to/optimization/skills.md#create-and-inspect) for a version, select **Start scan** and review the criteria and evidence.
2. Create a Skill trigger dataset and review the positive and negative cases. Run an experiment with this dataset.
3. To compare two versions, copy the experiment and change only the Skill version. Select both experiments and a baseline, then [compare cases](docs/en/how-to/evaluation/skill-experiments.md).

![Start scan and six analysis criteria for an order Skill](docs/images/static.en.png)

### Optimize a Skill

Select **Open Skill optimization** in the root-cause report. Confirm the findings and configure a strategy. Dataset experiments reuse their settings. For trace experiments, select an execution target for replay. If no experiment can run again or dispatch fails, download the ZIP for manual verification. [Verification steps](docs/en/how-to/optimization/skills.md)

## Hands-On Tutorials: Trace → Diagnose → Fix → Evaluate → Optimize

Follow the [order discount walkthrough](docs/en/tutorial/order-workflow.md) or use the [Coding Agent demo](docs/en/how-to/platform/coding-demo.md) for a full project.

| Step | Action                                                    | Check                                            |
| ---- | --------------------------------------------------------- | ------------------------------------------------ |
| 00   | [Set up](docs/en/tutorial/README.md)                      | A trace opens                                    |
| 01   | [Observe](docs/en/how-to/observability/view-traces.md)    | Find the Skill and script calls                  |
| 02   | [Diagnose](docs/en/how-to/diagnosis/diagnosis.md)         | Separate execution errors from incorrect answers |
| 03   | [Fix](docs/en/how-to/optimization/skills.md)              | Inspect the draft files                          |
| 04   | [Evaluate](docs/en/how-to/evaluation/experiments.md)      | Keep the input and evaluator fixed               |
| 05   | [Compare](docs/en/how-to/evaluation/skill-experiments.md) | Check both scores and both traces                |

## Documentation

| Guide                                                                    | Contents                                           |
| ------------------------------------------------------------------------ | -------------------------------------------------- |
| [Documentation](docs/README.md) · [Tutorial](docs/en/tutorial/README.md) | Language index and first trace                     |
| [How-to guides](docs/en/how-to/README.md)                                | Operations, setup and workflows                    |
| [Reference](docs/en/reference/README.md)                                 | Configuration, REST, OTLP and device communication |
| [Explanation](docs/en/README.md)                                         | Execution identity, data flow and development      |
| [Development guides](docs/en/develop-guide/README.md)                    | Integrating new Agent platforms; developing database adapters, evaluators and RAS components |
| [Designs](design/README.md)                                              | Module design and decisions                        |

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
3. Fork the target community's repository, create a working branch, make the change, update the relevant documentation, and run `npm test`. Submit a PR to the same community's repository describing the purpose and validation results.

## Open-source License

Agent Insight is licensed under [Apache-2.0](LICENSE). The original MIT copyright and permission notice is retained in [LICENSE-MIT-Historical](LICENSE-MIT-Historical) for historical code.

Independently licensed components retain their own terms. See [Third_Party_Open_Source_Software_Notice.txt](Third_Party_Open_Source_Software_Notice.txt) and the [license materials](licenses/INDEX.txt) for dependency versions, notices, license texts, and source references.

## Disclaimer

This product serves solely as a workflow orchestration tool and does not embed any AI model capabilities. When users integrate AI models for specific business scenarios, they shall bear full responsibility for compliance obligations under the EU AI Act and other relevant regulatory frameworks.

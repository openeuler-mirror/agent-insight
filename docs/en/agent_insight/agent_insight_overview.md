# Agent Insight User Guide

Agent Insight helps you record how an agent executes a task and check task results and execution trajectories with evaluators. This manual covers platform installation, agent connection, trace analysis, and evaluation operations. It is intended for agent developers, testers, and O&M personnel with basic Linux knowledge.

## Feature Overview

The platform provides the following features:

| Navigation Entry | Purpose |
| --- | --- |
| **Runtime Observability > Trace Analysis** | Search execution records, view call trees, timelines, inputs, outputs, and durations, and import or export traces. |
| **Evaluation > Experiments** | Score collected traces, view details, retry failed evaluations, or correct scores manually. |
| **Evaluation > Datasets** | Maintain task inputs, reference answers, and trajectory samples to reuse the reference data required for scoring. |
| **Evaluation > Evaluators** | View preset scoring rules and create and manage custom LLM evaluators. |
| **Configuration > Model Registry** | Configure connection information for evaluation models and check availability. |
| **Configuration > Client Installation** | Obtain the AcTrail Linux connection command for the current account. |

## Workflow

1. The administrator installs Agent Insight and provides users with an accessible platform address.
2. Users log in to the platform and configure AcTrail data reporting on the hosts where agents actually run.
3. Users run an agent task once and view the collected results in Trace Analysis.
4. Users configure an evaluation model, select existing traces, reference answers, and evaluators, and create an evaluation experiment.
5. Users check the scoring rationale against the original inputs and outputs and save typical samples as datasets.

Collection and evaluation are two separate steps. Viewing a trace does not require an evaluation model. Creating a regular experiment requires existing traces, and a dataset does not automatically drive an agent to re-execute a task. The platform determines the execution status from the collected information, and **Success** does not mean the answer is correct. An evaluation score is a judgment that a model makes according to specified rules and must be interpreted together with the original records.

## Platform Installation Contents

| Component | Location | Function |
| --- | --- | --- |
| Agent Insight server | Platform server | Receives data, saves records, serves pages, and calls evaluation models. |
| SQLite database | Local data directory on the platform server | Saves execution records, model configurations, datasets, and evaluation results. |

Administrators install the platform through an RPM package, the `agent-insight.service` service manages it, and users access it through a browser. By default, the platform uses a local SQLite database, which is initialized automatically at startup. For installation steps and data paths, see [Installation and Maintenance](./agent_insight_installation.md).

## Connection Preparations

- **Collecting agent data**: On the host that runs tasks, prepare the target agent, AcTrail, and the official `otel-http` plugin, and then configure reporting to the platform. AcTrail and the target agent are part of the connection environment, which users deploy and configure independently.
- **Performing model evaluation**: Prepare an available model service and register its connection information on the platform.

The platform server and the agent hosts can be different machines. Agent hosts must be able to access the platform address, and the platform server must be able to access the model service during evaluation. For details, see [Logging In and Connecting the Agent](./agent_insight_connection.md) and [Registering a Model](./agent_insight_models.md).

## Reading Order

| Goal | Chapter |
| --- | --- |
| Deploy and maintain the platform | [Installation and Maintenance](./agent_insight_installation.md) |
| Complete an observation and evaluation in the shortest flow | [Quick Start](./agent_insight_quickstart.md) |
| Configure accounts and data collection | [Logging In and Connecting the Agent](./agent_insight_connection.md) |
| Configure the model required for scoring | [Registering a Model](./agent_insight_models.md) |
| Analyze the process of one execution | [Trace Analysis](./agent_insight_trace.md) |
| Organize samples and reference answers | [Managing Datasets](./agent_insight_datasets.md) |
| Select or write scoring rules | [Managing Evaluators](./agent_insight_evaluators.md) |
| Run and analyze evaluations | [Running Evaluation Experiments](./agent_insight_experiments.md) |
| Troubleshoot usage issues | [FAQs](./agent_insight_faq.md) |

## Terminology

| Term | Meaning |
| --- | --- |
| agent | A program that accepts tasks, calls models or tools, and produces results. |
| trace | The trace record of one execution. |
| span | An execution node in a trace, such as a model request or a tool call. |
| sub-agent | A sub-task agent spawned during the execution of the main agent. |
| token | The unit of measurement for model inputs and outputs. Whether they are recorded depends on the collected data. |
| reference answer | The expected result confirmed by the user, used by evaluators that depend on reference data. |
| evaluator | A rule that scores actual outputs or the execution process. |
| case | A task sample in an experiment; it can correspond to multiple evaluator results. |
| ingestion API key | The credential that attributes collected data to a platform account. It is different from the model API key. |

You can report issues through [Agent Insight Issues](https://atomgit.com/openeuler/agent-insight/issues).

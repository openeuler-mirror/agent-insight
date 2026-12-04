---
title: "How-to guides"
description: "Organizes available English procedures for platform maintenance and Agent integration, with links to Chinese guides."
keywords: ["Agent Insight", "how-to guides", "platform maintenance", "Agent integration"]
changefreq: "monthly"
---

# How-to guides

The [GitCode Actions PR gate](../../../test/e2e/README.md#gitcode-actions-pr-门禁) shows eight jobs: one production build, complete UT, cases 001–005, and collection/gating. Test jobs reuse the checked build artifact and use separate databases. UT or case failure does not suppress the remaining cases, and missing or failed results fail the final gate. PRs targeting `master` run all five cases in Mock mode without a model key. Manual runs can select Real cases through repository variables and `E2E_MODEL_API_KEY`; only the selected Real case jobs receive that secret. The workflow uses a public dated amd64 SWR environment image with literal `[self-hosted, openeuler, x86, cpu=8]` labels. A test fork must select its own authorized pool, such as `[self-hosted, default, x86, cpu=4]`; Runner sharing is configured per repository. Each build, UT and case job regenerates Prisma Client from the checked-out schema; only dependency lock drift requires rebuilding that environment image. To retry an existing run, choose “Re-run all Jobs”; reruns retain the original commit and workflow. An older PR must first include the updated master workflow in its source branch, then be pushed to trigger an update. Open a PR's Checks tab or the Actions run overview to inspect individual job steps. Signed-in users can read each completed Job Summary below the artifact list; `pr-e2e` contains the final public reports. Required branch checks still need repository configuration.

See [How-to guides](./navigation.md). The [coverage index](../navigation.md) identifies translated bodies and remaining Chinese-only guides.

For CSV batch paste and file upload, quote fields containing commas, line breaks, or double quotes, and escape each embedded double quote as `""`. Quoted line breaks remain within one sample. Malformed or unclosed quotes reject the entire batch with an error. See the [dataset import guide (Chinese)](../../zh/how-to/evaluation/datasets.md#批量导入数据项).

- [Dataset versions and Case drafts (Chinese)](../../zh/how-to/evaluation/datasets.md#sqlite-的数据集版本与逐轮-case)
- [Experiment versions and native multi-turn execution (Chinese)](../../zh/how-to/evaluation/experiments.md#sqlite-的版本冻结与多轮评测)
- [Evaluator history and configuration comparison (Chinese)](../../zh/how-to/evaluation/evaluators.md#sqlite-的评估器版本)

For an existing or custom single-step Linux Task, follow the [import and first-run guide (Chinese)](../../zh/how-to/evaluation/benchmarks/onboard-custom-benchmark.md). See the [Benchmark protocol](../reference/evaluation/benchmark-protocol.md) for scoring, archives and Trace association.

During Skill optimization, scrolling up pauses automatic output following, including progress and completion updates. Scroll back to the bottom to resume. See the [Chinese Skill optimization guide](../../zh/how-to/optimization/skills/optimize.md).

Before checking Benchmark execution targets, verify the signed-in account and its dataset/client visibility. An empty list may reflect account scope; an online client or selectable target does not prove environment readiness or deployment of new integration code.

- [Chinese documentation](../../zh/how-to/navigation.md)
- [English documentation status](https://gitcode.com/openeuler/agent-insight/blob/master/docs/en/README.md)
- [Migration review (Chinese)](https://gitcode.com/openeuler/agent-insight/blob/master/design/platform/docs-migration/migration-review.md)

OpenCode compatibility: updated Agent Insight resident clients support Skill snapshot isolation and read-only trigger analysis on OpenCode 1.x and 2.x (native validation: 2.1.4). Skill case generation and A/B require snapshot capability; trigger analysis additionally requires routing capability. If capabilities are missing, check the resident client version and reported capabilities; upgrading OpenCode alone is insufficient. See the [Chinese execution guide](../../zh/explanation/evaluation/skills/overview.md#opencode-执行兼容性).

Skill experiments display “Waiting for Trace ingestion” after the Agent finishes. Ingestion has a separate 60-second deadline; a timeout retains the Trace ID and does not automatically rerun the Agent. Check the collector and uploader before retrying.

Full-suite prerequisites: install the Python dependencies declared by both RAS packages, provide `pwsh` and `sqlite3` on PATH, and build the Trae collector with `npm run compile --prefix scripts/trae-collector`. Set both `AGENT_INSIGHT_RAS_PYTHON` and `RAS_PYTHON` to the prepared Python interpreter so isolated installer tests retain access to it. Use a separate SQLite database initialized with the current Prisma schema and an isolated `AGENT_INSIGHT_HOME`. See the [Chinese development guide](../../zh/how-to/platform/conventions-and-extension.md).

Skill optimization verification excludes trigger-routing samples. When a complete matching source experiment exists, only the candidate runs on the original client/model with frozen evaluators, reusing historical baseline scores. Local baseline evidence can be reused for seven days only when execution inputs and configuration match; changed grading criteria re-score cached output. Unchanged candidates reuse the successful static evaluation within the same finalization. Skipped or incomplete behavior verification is shown explicitly and requires experiment retesting. See the [optimization guide](../../zh/how-to/optimization/skills/optimize.md).

Skill optimization now requires per-case non-regression and explicit success for previously failed targets. Verification is linked to the final candidate and reusable only while files, cases, scores and configuration still match. Applied plans do not automatically resolve issues. Skills should use the standard `references/` directory. Targeted follow-up requests keep their scope; fresh optimizer sessions avoid replaying large tool histories, and evaluation retry diagnostics remain inspectable. See the [Chinese optimization guide](../../zh/how-to/optimization/skills/optimize.md) for current behavior.

Temporary verification experiments created during optimization are automatically soft-deleted after completion, failure or confirmed cancellation. Reports retain summaries and internal evidence remains available for validated reuse. Source experiments and explicitly initiated retests remain available; deleted temporary experiments no longer have report links.

For source deployments, run `npm install` to prepare the platform Harbor CLI when automatic Hub imports are enabled. Start Insight and confirm the dataset appears on the platform. Run the client installation command on the execution host. Select a client-reported Agent such as OpenCode’s `build`, xiaoO’s `defaultagent`, or your JiuwenSwarm Agent. Run one case and check its score, submission and Trace ID. [Benchmark deployment and acceptance (Chinese)](../../zh/how-to/evaluation/benchmarks/deploy-services.md)

After a diagnosed optimization passes retesting and is published, deploy it to the source client from the optimization record. The client creates a version-labelled backup before replacing the Skill. See [deploying a published version (Chinese)](../../zh/how-to/optimization/skills/optimize.md#6-下发已发布版本).

[Deploy on OpenShift](./platform/deploy-openshift.md) covers UBI9 images, PVC/SCC, HTTPS Routes, Developer Sandbox builds and acceptance.

Dataset options show the name, type, and case count. When generating a Trace in an ordinary Agent experiment, the Agent chooses from the Skills available in its runtime environment. In Skill use-case experiments, the wizard header shows the selected Skill and version. In A/B experiments, the header shows the Skill and each group shows its version or the no-Skill baseline. See the guides for [ordinary experiments](../../zh/how-to/evaluation/experiments.md), [use-case analysis](../../zh/how-to/evaluation/skills/use-case-analysis.md), and [A/B testing](../../zh/how-to/evaluation/skills/ab-test.md) in Chinese.

For internal model gateways, all providers support custom headers and optional API keys. Choose Anthropic Messages or OpenAI Compatible in advanced settings. See [model registration (Chinese)](../../zh/how-to/platform/settings/model-registry.md#anthropic-与内网模型网关).

Missing platform evaluation models are reported with a model registry link in progress dialogs and evaluator error cards. Add a model, test its connection and set it as default, then return to retry scoring; existing output and Trace can be reused without rerunning the Agent. Authentication, timeout and response-format errors retain their specific messages. See [experiments (Chinese)](../../zh/how-to/evaluation/experiments.md#查看单条-case-详情) and [model registration (Chinese)](../../zh/how-to/platform/settings/model-registry.md).

The experiment wizard lists one `jiuwenswarm` option for historical JiuwenSwarm root traces reported as `main_agent` and clients that can run JiuwenSwarm. Selecting it lets you use existing traces or configure a Harbor run when a client is ready. [Experiment guide (Chinese)](../../zh/how-to/evaluation/experiments.md)

Skill use-case and A/B experiments list saved custom evaluators regardless of their historical ready/draft status. Custom evaluator cards and list rows no longer show those status badges. Stored status values remain compatible; no data migration is needed. Required reference answers and dataset inputs are still checked, and built-in evaluator status and retirement rules are unchanged. Trigger analysis retains its dedicated evaluator. See the [evaluator guide (Chinese)](../../zh/how-to/evaluation/evaluators.md).

Skill use-case, A/B and trigger experiments share the execution concurrency setting (default 1). Each A/B side consumes one execution slot. Reuse and reruns preserve the saved value. Update and restart the execution client to enable concurrency greater than 1 and keep environment checks and cancellation commands responsive during execution. Existing evaluation limits still apply. See the [Skill execution guide (Chinese)](../../zh/explanation/evaluation/skills/overview.md).

Skill and ordinary experiment lists share automatic refresh: active records refresh every five seconds until all visible experiments finish. The Skill list pauses while creating an experiment or viewing results. Refresh failures retain the last confirmed records and retry automatically.


Trace filtering supports **Time → Custom time range** with optional start/end bounds to the second, interpreted in the displayed browser time zone. Select **Apply** to update the list and statistics together. At least one bound is required; invalid or reversed bounds cannot be applied. **Cancel** discards edits. Presets clear custom bounds. Links and same-tab filter memory preserve the range; reset clears it. See the [Trace guide (Chinese)](../../zh/how-to/observability/view-traces.md#2-筛选区).

[JiuwenSwarm integration upgrades](../reference/observability/client-compatibility.md#jiuwenswarm) cover extension updates, container endpoints, and complete Trace acceptance.

JiuwenSwarm enterprise Trace selection, Case append and watch mode share authorized-directory name mappings. See [the experiment guide, Chinese](../../zh/how-to/evaluation/experiments.md#选择已有-trace) for missing/conflicting metadata and same-name scope.

[Explicit inference gateway setup](./observability/inference-gateway.md) separates collector installation from model endpoint enrollment.

Administrators (default: `admin` when `AGENT_INSIGHT_ADMIN_USERS` is empty) can read all users’ Traces. Their Trace list includes a **User** column and an administrator-only **User** filter (default: **All users**). Selecting an owner filters the list and statistics together and supports links, same-tab filter memory, and reset. Their dashboard continues to aggregate all users’ Traces. Ordinary users continue to see their own data. An explicit administrator list replaces the default. See the [Trace visibility guide (Chinese)](../../zh/how-to/observability/view-traces.md#列表页总览).

To run SWE-bench with OpenCode, select the imported dataset in the experiment wizard and choose an OpenCode Agent reported by the client, such as `build`. Select the client, choose a reported model and the cases, then continue to environment preparation. Open a case to see the evaluation result and download its evidence ZIP when available. Follow the execution trace to review the Agent's actions. [SWE-bench guide (Chinese)](../../zh/how-to/evaluation/benchmarks/deploy-swe-bench.md)
[Enable an isolated Storage Core Trace workflow](./platform/storage-core.md): explicit initialization, private configuration, password login and bounded Trace reads.


Provision databases independently, then follow the [configuration examples and application installer](platform/storage-core.md) for SQLite/ClickHouse or PostgreSQL/ClickHouse.

Core defaults to 64 concurrent request slots. Inspect failed ingestion receipts and retry status before following [batch recovery](./platform/storage-core.md#recover-ingest).

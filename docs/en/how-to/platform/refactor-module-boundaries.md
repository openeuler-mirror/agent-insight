# Develop and review modules in the frontend/backend refactor

The [Chinese guide](../../../zh/how-to/platform/refactor-module-boundaries.md) specifies the repository rules for code under apps, packages/core and extensions.

| Change | Owner and review criterion |
| --- | --- |
| HTTP contract and endpoint | Declare the operation under apps/server/rest-interfaces. Controllers map authenticated requests and results through public Core contracts and shared input validation. HTTP-only decoding belongs in `apps/server/src/http/`. The web app calls REST. |
| Business method | Declare the public TypeScript contract in the owning module’s service file. Put authorization, transactions, use-case sequencing and internal rules in application. Callers depend on the public contract. |
| Replaceable functionality | Declare the contract in the owning module. Add the implementation under extensions/module/category/key and declare it in the category registry. Bootstrap selects implementations. Host-specific conversions belong to the module’s adapters. |
| Device and infrastructure contracts | Device commands address a specific client. The shared protocol defines envelopes, acknowledgements and results. Keep common types, storage drivers and the platform Agent runtime in their respective foundation modules. Foundation dependencies point inward. |
| State and failure | Name the state owner, identifier, success condition and retry behavior. Persist accepted work, use idempotency keys on retry and verify ownership before completing a recovered job. Return a safe error code, error ID and request ID. |
| Verification | Put unit tests under test/UT and end-to-end scenarios directly under test/ST. Update the contract, affected callers and documentation together. |

The standalone Benchmark scorer shares the platform error format and logging policy. Browser-local errors send only the code and correlation ID to same-origin `POST /client-errors`. Delivery depends on Web reachability and rate limits.

Use the [observation service](../../../../packages/core/observation/trace-service.ts) and [device protocol](../../../../packages/core/foundation/device-protocol/index.ts) as reference contracts.

Use PascalCase role names for interfaces, camelCase verbs for methods and kebab-case filenames. Public business services use Service. Replaceable components use a role such as Evaluator, Adapter, Processor, Store or Provider. Name inputs and results after their business meaning. Omit the I prefix and Interface suffix.

Register storage operations in the business adapter at assembly. Use `registerTransactions()` for read snapshots and writes, and `registerAnalyticalOperations()` for ClickHouse queries, inserts and deletions. Adapters that define an operation catalog and runtime input parsers use `StorageOperationRegistry` with `createTransactionalStore()` or `createAnalyticalStore()`. Both forms validate the registered kind and trusted caller scope. SQL and sessions stay within the registered handlers. A write spanning several modules uses one registered operation and one connection. Document the coordination keys, lock order and replay behavior, and verify that unrelated writes commit independently of each other. [Storage operation host](../../../../packages/core/foundation/storage/operation-host.ts)

## Run unit and system tests

Run `npm test` at the repository root to discover unit tests recursively. Tests are grouped by caller and business module. They guard contracts, authorization, errors, versioning, transactions, retries and state transitions. Run `npm --prefix apps/web test` for the Web subset.

Run the flat system-test directory with isolated PostgreSQL and ClickHouse in Docker. The model test endpoint is local. Supply the actual `EXPERIMENT_TEST_OPENCODE_BINARY` path to exercise Agent and device execution.

```sh
OBS_TEST_TRANSACTIONAL=postgresql node --import tsx --test --test-concurrency=2 test/ST/*.test.mjs
```

## Run the priority Mock workflows

Set the corresponding platform startup flags and sign in with project credentials. The Mock uses process-local data and clears it on restart. The [workflow matrix](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#第-2-步优先能力联调) lists the flags and sample pages.

- Benchmark generates sample results by default. To send execution and evaluation callbacks from a test program, also set `EVALUATION_BENCHMARK_CALLBACK_DEVICE_SECRET` and `EVALUATION_BENCHMARK_CALLBACK_EVALUATION_SECRET`. Each secret needs at least 24 characters and must differ from the other secret and the project token. Send `base64url(resourceId).base64url(HMAC-SHA256(secret, JSON.stringify([projectId, kind, resourceId])))` as a bearer credential. Use `execution` with the run ID and `evaluation` with the evaluation ID. The six operations and the multipart fields are listed in the [Benchmark REST contract](../../../../apps/server/rest-interfaces/benchmark.openapi.json).
- Open Workbench session `workbench-mock-session-static-repair` to run a static evaluation that fails the quality gate. Start AI repair and open the linked session to inspect the simulated candidate and retest.
- In Workbench Watch Mode, start with an existing Trace. The Mock adds and scores one sample Trace. Open the experiment report to inspect the results and stop automatic tracking.
- Enable `OBSERVATION_EXECUTION_ARCHIVE_MOCK=1` to use task `mock-agent-debug-task` in the trajectory picker and execution `mock-agent-debug-execution` for session and reliability evidence.
- Manual reliability datasets use the standard dataset version store. Run the database upgrades and enable `EVALUATION_BENCHMARK_MOCK=1` in a test environment for the sample fault modes. Saved revisions remain readable with mocks disabled. Writes require a fault-mode catalog and return `DATASET_FAULT_REGISTRY_UNAVAILABLE` when the catalog is missing.
- Enable `EVALUATION_BENCHMARK_MOCK=1` and `DIAGNOSIS_WORKSPACE_MOCK=1`. Finish a Benchmark run and open a case. Select the score, preview the linked Trace or artifacts, and start a diagnosis. Reopen the report from the same case.
- A published optimization candidate awaits external verification. Record the outcome from Workbench or the version page. A passing version can be activated separately. Skill generation uses the project's model settings and requires Tavily configuration to enable web search.

| Startup flag | Workflow to verify |
| --- | --- |
| `OBSERVATION_TRACE_TAG_MOCK=1` | Import a Trace. Create a tag in Version Management, then attach, replace, or remove it from the Trace detail page. |
| `EVALUATION_EXPERIMENT_FEEDBACK_MOCK=1` | Enable the Workbench or experiment trajectory Mock. Open a scored case, adjust or clear the manual score, and post comments on the experiment, case, or result. |
| `PLATFORM_QUICKSTART_GUIDE_MOCK=1` | Sign in with project credentials. Mark a Quick start stage, reload to read back progress, then pause, resume, or reset the guide. |

Trace content comes from observation storage. Tags, manual scores, comments, and guide progress live in their Mock processes. Experiment aggregates continue to use automated scores.


## Exercise the remaining module workflows

Each REST operation lists the relevant flags and scope in its `x-mock-scope`. Keep the fixtures in a separate test project.

| Workflow | Startup configuration |
| --- | --- |
| Observation and Skill sync | Use the scoped observation flags for search, relationships and ingestion. Enable `OBSERVATION_SKILL_SYNC_MOCK` with `OPTIMIZATION_WORKSPACE_MOCK` to download pinned Skill archives. Use `OBSERVATION_LANGFUSE_MOCK` and its dedicated credentials to submit OTLP JSON over HTTPS. |
| Evaluation, diagnosis, and optimization | Use the flags for dataset generation, evaluation requests, batches, configuration, quality, and specialized evaluation. Enable `DIAGNOSIS_WORKSPACE_MOCK` for case diagnosis. Enable `OPTIMIZATION_WORKSPACE_MOCK` together with `EVALUATION_WORKBENCH_MOCK` for linked Skill operations. |
| Account flows | Enable `PLATFORM_ACCOUNT_MOCK` with an HTTPS origin and a local fixture account. Set `PLATFORM_ACCOUNT_MOCK_EXTERNAL_MODE` to `organization` or `idaas_oauth` to follow the selected login flow. Authenticate with the configured test account. |
| Devices and model access | Use `PLATFORM_INSTALL_DOWNLOAD_MOCK` for fixture downloads. Enable both lifecycle and management flags to verify device configuration snapshots and acknowledgements. Use `PLATFORM_TASK_MODEL_MOCK` and `OBSERVATION_MODEL_PROXY_MOCK` for offline model replies. |

Install and worker samples print an explanation. Two VSIX packages and two manifests require distribution artifacts. PDF parsing, protobuf ingest and real provider requests require their dedicated integration tests. The [REST and Core coverage matrix](../../../../design/platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md#第-2-步接口与-mock-核对) records the applicable modes.

CSV imports with a header need both input and expected output columns. Without a header, enter input and expected output in that order. Quote fields containing commas, newlines, or quotation marks, and double any quotation marks inside a quoted field. Ordinary and trajectory datasets keep cases containing only an expected output.

Open `/quality` and filter by Agent, time range, and Skill. Review the overall score, dimensions, issue attribution, and trends. Select a trend interval to inspect its executions and open their Traces. The native report reads indexed Traces and trajectory evaluations owned by the signed-in account. Run `node --test test/ST/evaluation-dataset-generation-no-mock.test.mjs` to verify readback across two instances. [Quality monitoring REST contract](../../../../apps/server/rest-interfaces/evaluation-insights.openapi.json)

## Use persisted observation data

Create the target PostgreSQL database, then run `npm run observation:migrate` from one deployment process. New deployments use the fixed internal scope `default` without setting `PROJECT_ID`. When upgrading a deployment with an older scope such as `acceptance`, migrate a copy of the transactional database, analytical database and artifact directory together. Preserve relational keys and file digests, recalculate artifact scopes and references, then verify login, archived traces and experiments before switching traffic. Configure the same PostgreSQL, ClickHouse and shared artifact directory for each platform instance. Use `GET /health` for process liveness and `GET /ready` to gate traffic on readable database tables. The latter returns a correlated 503 error while dependencies are unavailable. With the observation browser, archive, tag and ingestion Mock flags disabled, Trace search, Agent Overview, Fleet and Version Analysis read indexed Traces. PostgreSQL stores the tag catalog and bindings. Session details show stored messages and spans.

Trace indexing, ordinary experiments, and OpenCode device delivery wake up on PostgreSQL notifications after the task transaction commits. Each API instance uses a dedicated listening connection and checks for pending work immediately on startup and reconnection. Device delivery also checks when the client sends `READY`. The idle fallback defaults to 10 seconds and can be adjusted with `OBS_WORK_FALLBACK_MS` (100–60000 milliseconds). PostgreSQL remains the source of truth for jobs, leases, and receipts. The fallback discovers jobs whose wakeup was missed or whose lease has expired.

Trace lists filter, sort, and paginate against the ClickHouse `observation_trace_summaries` table. The indexer prepares summaries for the authorized receipt versions before publishing a batch. Before upgrading, back up both databases. Run `npm run observation:migrate` from a single deployment process and wait for the historical summary backfill to finish before starting the new API. The backfill can be rerun.

The Trace details page requests up to 100 paginated spans at a time. A sub-agent deep link also includes the requested span and a bounded ancestor chain on the first page. Use Load more to continue. A changed Trace invalidates old cursors and prompts a refresh. Full Trace export remains an explicit action.

### Trace access

Regular accounts can view and export their own Trace data and download their own raw receipts. Project administrators can read all data in the project. When multiple accounts contribute to the same Trace ID, each regular account sees only the spans it owns. PostgreSQL determines which indexed receipts the requester can read. ClickHouse searches and paginates the browser list and calculates dashboard aggregates over those receipts.

Existing `/trace?taskId=…` and `/trace?executionId=…` links look up the execution in the current project and open the accessible Trace details. Returning to the list restores filters and page number from the link. If the session expires while browsing, use the sign-in prompt to return to the same filters and page or to the selected span on the detail page. Use the sign-in prompt in Agent Overview, Dashboard, Version Management, or the collaboration graph to return to that page. A collaboration detail link retains the collaboration or Trace.

The Trace list IP column shows the public address observed by the API when it receives OTLP Trace data. Local uploads, private peers, and older records without a captured address show an empty value. Behind a proxy, set `AGENT_INSIGHT_TRUSTED_PROXY_HEADER` to `x-forwarded-for`, `x-real-ip`, or `cf-connecting-ip`, and set `AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES` to the exact comma-separated IPs of the proxies the API can trust. Configure those proxies to append the real peer to `x-forwarded-for` or overwrite a single-address header.

Foundation selects the configured providers. The built-in defaults are `postgresql` for transactions, `clickhouse` for analytics, `filesystem` for artifacts, and `memory` for the bounded per-process cache. The corresponding variables are `OBS_TRANSACTIONAL_ADAPTER`, `OBS_ANALYTICAL_ADAPTER`, `OBS_ARTIFACT_ADAPTER`, and `OBS_CACHE_ADAPTER`. Replicas share the databases and artifact directory.

RAS delivery IDs deduplicate events within a project and task. The execution details and reliability dashboard display reported faults and recovery evidence for matching indexed tasks. RAS deletion reports the number of removed events. The artifact store retains received OTLP logs and metrics.

Use `PATCH /v1/projects/{projectId}/observation/data` with an execution ID or an unambiguous task ID to save an execution's display query, label, or feedback. These annotations appear in the caller's browser and query results. Trace details and exports retain the collected evidence.

Use OTLP/HTTP for OpenTelemetry SDKs and Collectors. For SDK environment configuration, set `OTEL_EXPORTER_OTLP_PROTOCOL` to `http/protobuf` or `http/json` and `OTEL_EXPORTER_OTLP_ENDPOINT` to `https://platform.example/v1/projects/your-project/observation/otlp`. The SDK appends `/v1/traces`, `/v1/logs`, or `/v1/metrics`. Use a full URL for any signal-specific endpoint. Set `OTEL_EXPORTER_OTLP_HEADERS` to `Authorization=Bearer%20<project-capture-credential>`. The credential and URL determine the project and reporting identity. [Ingestion REST contract](../../../../apps/server/rest-interfaces/observation-ingestion.openapi.json)

All three signals accept gzip and return HTTP 200 on success. Trace indexing runs asynchronously. The artifact store retains the original Trace bytes and the decoded OTLP JSON envelopes for Logs and Metrics, including resource and scope. Use the `X-Error-Id` and `X-Error-Code` response headers to locate server logs. Run `node --test test/ST/observation-indexed-no-mock.test.mjs` to verify ingestion across two instances. Langfuse uses its dedicated HTTPS endpoint and the `OBSERVATION_LANGFUSE_PUBLIC_KEY` and `OBSERVATION_LANGFUSE_SECRET_KEY` credentials.

Select **Dify** on the install page. If your containers require another Trace endpoint, enter an address they can reach, then run the Linux / macOS / WSL command in the Dify deployment directory. For manual configuration, expand **Offline downloads and manual setup** and use **Manual OpenTelemetry setup**. Configure both Dify `api` and `worker` services with these values, replace `OTLP_API_KEY`, and verify that both containers can reach the platform. The Dify native exporter sends traces and metrics. Filter observations by Dify and open the Trace to inspect node input and output, models, token usage, and tool errors. For a deployment with a separate `dify-agent` service, copy the **Agent trajectory settings** into that service. The API, Worker, and Agent send to the same project receiver. Agent traces are independent by default. To capture message and tool content, explicitly set `DIFY_AGENT_TRAJECTORY_INCLUDE_CONTENT=true` on the Agent service.

When an Agent Insight collector sends OTLP with `agent.insight.framework`, observation normalizes its framework, session, model, token, tool, input, and output fields. Point the collector at the project OTLP URL and use the project Bearer credential. Original attributes remain available on each span.

The install page lists the reporting URLs for the selected frameworks. Paths in this table use the prefix `/v1/projects/{projectId}/observation/`.

| Frameworks | Trace source and path |
| --- | --- |
| OpenCode, OpenClaw, Hermes, xiaoO, JiuwenSwarm, LlamaIndex, Qoder, AcTrail, Pi Agent, Qwen Code, Codex, QwenPaw, MCTS (xGovernor), WorkBuddy, Dify | `POST otlp/v1/traces`. Use the native exporter or corresponding collector. OpenClaw can use its diagnostics-otel plugin. |
| Claude Code, CodeAgent, DeepSeek Harness | `POST otlp/v1/logs`. The platform builds Traces from recognized session events and retains the log archive. Copy the Claude Code exporter settings from the install page. |
| Trae IDE | `POST ingest/upload` for session snapshots. |
| Qwen Code | Also archives native logs through `POST otlp/v1/logs`. |
| MCTS (xGovernor) | Traces use OTLP. Session bindings and collaboration events use the project reporting URLs. |

The OpenCode collector records local events and the uploader encodes them as an OTLP Trace. Each turn has its own Trace, with a shared conversation ID across turns. The uploader sends the start marker and completed child spans during execution, then sends the final root span. A child agent appears under the `task` call that started it. Tool details show the call status reported by OpenCode. The uploader retains pending batches on disk and retries with the same idempotency key when connectivity returns.

OpenCode is selected by default on the client installation page. With a standalone account, wait for account verification, then select additional frameworks under **Agent integrations** and copy the command for the target operating system. Clear all selections if you want the installer to prompt for frameworks in the terminal. Use the sidebar to copy your personal key and check the reporting channels for your selection. The OpenCode installer writes your `AGENT_INSIGHT_API_KEY` and platform URL to `~/.agent-insight/.env`. Restart OpenCode to begin reporting. The key grants access to installation assets and OTLP intake. Changing the password or disabling the account invalidates the key.

For LangChain or LangGraph, copy the environment variables from its integration card. For LlamaIndex, install the collector in the application's Python environment, then add the one-line registration code to the entry point. The AutoGen card shows SDK availability and provides **Configuration and application code**, including the project-specific Trace endpoint and application snippets.

Build the release assets with `node deploy/collectors/build-opencode.mjs <output directory>`. The build registers the OpenCode collector and uploader in the distribution manifest. Set `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` to that directory. Existing clients can rerun the command from the installation page to update their destination and personal key.

CodeAgent uses a shell wrapper to enable native OTLP Logs on Linux and macOS. After setup, reopen Bash or Zsh and run `codeagent` as usual. Hermes on Linux and macOS uses its existing observability plugin. If setup prompts you to enable it manually, run `hermes plugins enable agent_insight_hermes --no-allow-tool-override`, then restart Hermes.

AcTrail one-click setup supports Linux and WSL with an existing `actraild` deployment and the official `otel-http` plugin. For manual configuration, set the exporter `endpoint` to the Trace URL shown on the install page. In `[[headers]]`, set `name = "Authorization"` and `value = "Bearer <personal reporting key>"`. The platform identifies AcTrail from its semantic events, retains the original capture profile name, and extracts models, token usage, tool calls, and tool results.

JiuwenSwarm setup registers the observability extension in the data directory. Restart an AgentServer that uses `EXTENSION_DIRS` to load the extension and send traces through the built-in exporter. If the server sets an explicit extension allowlist, enable `agent-insight-observability` there.

Pi Agent on Linux and macOS uses a local extension and requires Node.js 22.19 or later and Pi CLI 0.82.1 or later. Restart Pi after setup to start reporting traces per task. MCTS (xGovernor) uses the `agent-insight-mcts-run` proxy launcher. Enter the absolute MCTS repository path on the install page. Terminal setup checks the existing configuration and current directory before prompting for it.

On Windows, WorkBuddy setup registers a scheduled task to collect its native session traces continuously.

After a task completes, WorkBuddy 5.11.7 on macOS writes a native Trace under `~/.workbuddy-ai/traces/<PID>/trace_*.jsonl`. From the repository root, run `node --import tsx apps/client/cli/export-workbuddy-trace.ts --trace-file "<completed JSONL path>"`. Set `AGENT_INSIGHT_PLATFORM_URL` and `AGENT_INSIGHT_CAPTURE_TOKEN` for the receiving platform. Set a matching `PROJECT_ID` for deployments with a custom scope. Use `--session-id` when you know the WorkBuddy session ID. Add `--include-content` to export available conversation text and tool inputs and outputs. The command processes the selected file. Filter the Trace page by WorkBuddy after upload.

On Linux, xiaoO 0.1.0 provides collection through Hooks. Download `xiaoo-collector.py` from the install page and place it in a stable directory. With Python 3.9 or later, run `python3 /absolute/path/xiaoo-collector.py manifest > /absolute/path/xiaoo-hooks.json`. Add the absolute path to the generated JSON to the `[hooker].plugins` list in your xiaoO configuration. Before starting xiaoO, copy `AGENT_INSIGHT_OTLP_TRACES_URL` and `AGENT_INSIGHT_CAPTURE_TOKEN` from the install page into the process environment. Optionally use `AGENT_INSIGHT_XIAOO_MODEL` to set the model display name. The collector sends the Trace after the session ends, including tool inputs and outputs, model usage, and child-agent relationships. On network failure it retains pending batches and retries on the next session state event. Enable collection for tasks and tools whose contents may be sent to the platform.

xiaoO one-click setup on Linux requires Python 3.11 or later. It registers the Hooks, stores the endpoint and personal key, and preserves existing plugins. Restart xiaoO after setup. The release builder also publishes `xiaoo-collector.py` for manual setup.

Qoder CN CLI one-click setup on Linux and macOS merges the collector into existing Hooks. Qoder Desktop and JetBrains use their own plugin packages.

Download `agent-insight-qoder.vsix` from the install page and use **Install from VSIX** in Qoder Desktop. Run **Agent Insight: Configure Qoder Desktop Collector**, enter the full project OTLP Trace URL as Host, enter the project capture credential, and restart Qoder. The extension merges `~/.qoder/settings.json` or `~/.qoder-cn/settings.json` for the desktop distribution. Tool and session events then reach the platform directly over OTLP Trace.

The unified release build generates the Qoder Desktop VSIX. To publish the JetBrains plugin, set `JETBRAINS_HOME` to an IDE installation with JBR and the IDE libraries. The install page then provides `agent-insight-qoder-jetbrains.zip`.

The release build provides the Trae installer and VSIX. Setup merges the global Hook configuration. In Trae, enable global Hooks and select local automatic execution once. The current plugin sends session snapshots with the personal key. A plugin that still uses the previous address can use the device-local relay described below.

The macOS and Linux Hooks write to a local queue grouped by session. Events are limited to 16 KiB and session files to 4 MiB. The default queue limit is 32 MiB, with seven-day retention. Set `AGENT_INSIGHT_TRAE_SPOOL_MAX_BYTES` or `AGENT_INSIGHT_TRAE_SPOOL_RETENTION_DAYS` to adjust the queue. Near the limit, the Hook omits large bodies first. Capture activity checks retention and reclaims idle files that the platform has acknowledged. The uploader retains pending events and retries after an outage. The local Hook log records `TRAE_SPOOL_FULL` or `TRAE_SPOOL_EXPIRED` if events are dropped due to storage or time limits.

On Linux and macOS, OpenClaw setup enables the official `diagnostics-otel` plugin for the configured Gateway. A compatible, loadable plugin must already be installed. Restart the same Gateway profile after setup. For JSON5, split configurations, or profiles with a different OTLP destination, configure `diagnostics.otel` manually using the official guide. [OpenClaw OTLP settings](https://docs.openclaw.ai/gateway/opentelemetry/configuration)

When legacy OpenClaw diagnostics only export model usage and message handling, run `node --import tsx apps/client/cli/export-openclaw-trace.ts --session-key agent:main:main` after the session finishes. Set `AGENT_INSIGHT_PLATFORM_URL` and `AGENT_INSIGHT_CAPTURE_TOKEN` for the destination platform. Set a matching `PROJECT_ID` when the platform uses a custom scope. Use `--state-dir` to specify a native state directory. The exporter reads the default OpenClaw state directory when unset. The export includes models, tools, and confirmed child-agent relationships. Pass `--include-content` to include conversation text and tool inputs and outputs. Use one reporting method per session to avoid duplicate usage.

On first start or restart, wait for `Background startup completed` in the QwenPaw service log before submitting a test task. The HTTP service can start accepting requests while collection plugins are still loading. Restart Qwen Code after setup. Its native exporter sends and retries traces and logs using their respective endpoints. The Qwen Code filter covers the `qwencode` and `qwen-code` service names.

After setting up Codex CLI, use Codex’s Hook review flow to approve new hooks. The IDE extension is a separate VSIX download. DeepSeek Harness continues to redact its logs before sending them. Context bodies that depended on the previous dedicated expiration policy are omitted from the general logs.

Claude Code redacts conversation text by default. To include it in a Trace, set `OTEL_LOG_USER_PROMPTS=1` and `OTEL_LOG_ASSISTANT_RESPONSES=1` on the client. [Claude Code telemetry settings](https://code.claude.com/docs/en/monitoring-usage)

If an installed collector requires the previous address or the `x-witty-api-key` header, run the relay on the same device. Set `AGENT_INSIGHT_PLATFORM_URL` to the platform origin, `AGENT_INSIGHT_CAPTURE_TOKEN` to the capture credential, and `AGENT_INSIGHT_COLLECTOR_KEY` to the installed collector's local credential. Set a matching `PROJECT_ID` when the platform uses a custom scope. Run `node --import tsx apps/client/cli/relay-observation.ts` and point the collector to `http://127.0.0.1:4319`. Set `OBSERVATION_RELAY_PORT` to change the port. The relay handles supported reporting calls. The collector retains responsibility for retries and its local spool. Installer artifacts are supplied by the deployment.

Framework clients submit interactions to `/v1/projects/{projectId}/observation/ingest/upload` using project capture credentials. Use the returned `upload_id` to open the Trace. Claude supplements can enrich JSON session snapshots submitted by the same reporting identity. The framework handler emits standard spans and uses the same Trace batch intake and indexing as native OTLP.

When an older Codex collector sends multiple states for the same execution in one batch, the platform keeps the completed snapshot and restores tool and child-agent parent links using the execution ID.

Claude Code uses prompt and agent-source attributes from native logs to link child work. Events with insufficient correlation stay at the session level. DeepSeek Harness links parent and child Traces by the native parent-session ID within the same project and reporting identity.

The updated LlamaIndex collector records usage when the model stream finishes. Package the `agent_insight_llamaindex/` directory under `extensions/observation/agent-runtimes/llamaindex/` as `agent-insight-llamaindex.zip`, excluding `__pycache__` and `*.pyc`. Register the archive as the existing `llamaindex-collector` download asset. Update existing collectors and rerun the task to capture usage absent from earlier runs.

On the Trace page, search inputs, outputs, and Trace IDs. Use the compact controls above the list to filter by ownership, status, reliability, time, framework, product source, tag, and scope. Click the search box to choose a field, then set an operator and value. In the left filter panel, expand a field to add a condition. Product source uses the product label reported by the client. OTLP is the telemetry protocol. Administrators can filter by reporting user and see the **User** column by default. Enter a custom time range in the browser time zone, with second-level precision. Either endpoint may be blank. Entered endpoints are inclusive. Select a row or its **Detail** action to open the Trace. **Evaluate** opens the experiment case when a linked evaluation is available to the page, or the ordinary Trace detail otherwise. Use the numbered pager to jump to a page and show 20, 50, or 100 rows per page. Filters and pagination persist on reload and when returning from detail. The list refreshes automatically while the page is visible. On the detail page, the root Agent and its first level of child Agents have their event branches expanded by default. Model rows summarize the reported answer, reasoning, or tool calls. Select a span on the left to view its captured data. Tool, Skill, and general spans show inputs, outputs, and recorded errors. A Task with a linked child Agent shows its dispatch instructions and a child summary, with controls to locate the child in the tree or open its Trace. In the Agent panel, filter the timeline by event type and inspect captured Skills, system prompts, and Hook context. Model spans show model settings, usage, and call order. Expand the Assistant message to inspect its captured response, reasoning, or tool calls. When OpenCode provides input text only, the detail panel can reconstruct the available system prompt and preceding completed tool calls from the same Agent execution and labels the source. On the dashboard, open an Agent from **Agent reliability** and use **View traces** to filter the Trace list to that Agent. Use **Columns** to show or hide columns, and drag a header edge to resize it. Select one or more records and choose **Add to dataset** above the table to create a dataset or append to an existing one. Usage analytics are disabled by default. Set `AGENT_INSIGHT_USAGE_ENABLED=1` to expose usage analytics to administrators.

The Goal Plus observation pages, installer option, and snapshot endpoint have been retired. The collaboration graph can still display relationships from previously stored Goal Plus snapshots.

Clients use `GET /v1/projects/{projectId}/observation/ingest/sync/manifest` to discover accessible uploaded Skills and their active versions. Each `downloadUrl` provides the archive for that exact version. Configure `OBSERVATION_OPENCODE_SKILL_DIRECTORY` to sync a pinned version into the managed OpenCode directory.


When PATCHing an execution's final result, the platform saves the correction and enqueues a rejudge in a single transaction. Use the returned `rejudgeJobId` to read its state and score. The original Trace remains available for audit.

## Run native Benchmark and trajectory evaluations

Run `npm run observation:migrate`. Platform replicas share PostgreSQL, ClickHouse, and artifact storage. Configure the same callback signing key and callback URL on each replica.

| Process | Configuration |
| --- | --- |
| Platform | Set `EVALUATION_BENCHMARK_MANIFEST` to the JSON catalogue with the dataset ID, name, revision, adapter keys, required artifact names, and cases. Use plain artifact file names such as `answer.txt`. Each case has an `executionPayload` and an `evaluationPayload`. Set `EVALUATION_BENCHMARK_SIGNING_KEY`, `EVALUATION_BENCHMARK_EVALUATOR_URL`, `BENCHMARK_EVALUATOR_ADMISSION_TOKEN`, and `BENCHMARK_PLATFORM_URL`. |
| Enrolled device | Run `node --import tsx apps/client/cli/execute-benchmarks.ts` with its `DEVICE_CLIENT_*` settings and an absolute `DEVICE_BENCHMARK_RUNNER` path. The runner reads case JSON from stdin, writes files in its job directory, and returns file names and media types on stdout. Set `DEVICE_BENCHMARK_RUNNER_CONFIG` if the runner needs a local configuration file. |
| Scorer | Run `node --import tsx apps/server/src/bootstrap/benchmark-evaluator.ts`. Set the same `BENCHMARK_EVALUATOR_ADMISSION_TOKEN` and `BENCHMARK_PLATFORM_URL`, the scorer key, executable, private state directory, and port using `BENCHMARK_EVALUATOR_KEY`, `BENCHMARK_EVALUATOR_BINARY`, `BENCHMARK_EVALUATOR_STATE_DIRECTORY`, and `BENCHMARK_EVALUATOR_PORT`. Give each scorer process its own directory with permissions set to `0700`. The executable receives a JSON file path and returns the computed `score`, `verdict`, and `summary` on stdout. |

Start the enrolled device before selecting it in the experiment form. The device retrieves a case, executes it, and uploads its files. The scorer verifies the downloaded bytes and their digests before executing the configured scoring command. The report shows scores, failure codes, and submitted files. A device processes one case at a time. The platform rejects late results after cancellation. The device runner enforces its local timeout.

Official Benchmark acceptance requires its runtime, source data or images, the Agent and model, a compatible scorer, and network access for dispatch and callbacks. The isolated system test uses two platform replicas and executes real local commands to compute 0 and 100 from uploaded files. Run `node --import tsx --test test/ST/benchmark-native.test.mjs`.

Standalone trajectory evaluation uses indexed Traces. Experiment trajectory evaluation pairs each Trace with a case from the selected dataset revision. Both use the account's active model or configured platform OpenCode to obtain actual trajectory-quality and task-completion judgments. Missing configuration and malformed model output yield recorded errors. The system test uses a local model protocol endpoint. Both modes also support published custom LLM trajectory evaluators. Each run stores the selected evaluator version, prompt, and linked Skill instructions as rubric data. Check scoring quality against the deployed model separately.

The Agent selector includes main Agents with recorded traces and Agent targets reported by online devices. Select a historical Agent to filter recorded traces. Generating traces requires a matching execution target. Search evaluators or filter them by source in the final step. Case details show task input, the expected answer, and the recorded output side by side.

The batch workspace can execute selected cases from a pinned dataset revision or score existing Traces. Manual scoring and rescores reuse saved output. Ordinary experiments can select an eligible enrolled OpenCode device and one of its declared models. Benchmark reports support static HTML preview and original downloads. Case diagnosis uses recorded scores and artifacts, plus a pinned Trace when available.

## Run native Workbench evaluation and Agent Debug

Workbench Skill A/B experiments run selected dataset cases or reuse the inputs of existing Traces. Each enabled group uses a pinned Skill version. The report shows both groups and lets you rerun a single group for a case.

Run `npm run observation:migrate`. Platform replicas share PostgreSQL, ClickHouse, and artifact storage. Leave `EVALUATION_WORKBENCH_MOCK`, `OPTIMIZATION_WORKSPACE_MOCK`, `DIAGNOSIS_AGENT_DEBUG_MOCK`, and `DIAGNOSIS_DEBUG_WORKBENCH_MOCK` disabled.

1. Bind a registered Skill version in Workbench and run the static evaluation. Start AI repair from the blocking findings. Repair uses the account's active model or the configured platform OpenCode runtime. The workbench stores the original findings and candidate files. Reload the workbench to reopen a repair associated with the current evaluation.
2. Retest the candidate with the same static rules. A passing candidate for a registered Skill can be published as a version pending external verification. Verify and activate it in separate actions.
3. Start a use-case evaluation with an indexed Trace and a registered evaluator. With OpenCode configured, it can also run use cases with a pinned Skill snapshot. Watch Mode adds newly indexed Traces owned by the caller when the Skill name, version, and case input match. Stopping Watch Mode preserves recorded results.
4. Start Agent Debug from a Trace or the diagnosis workspace. The report stores recorded Span and RAS evidence for cross-instance reads and import. Rule-based reports work with no model configured. Model analysis and Skill review require suitable evidence and a configured model. Debug Workbench execution requires platform OpenCode. When OpenCode returns a Session ID, it appears in single-run results, A/B results, and comparison history.

The isolated acceptance tests use two platform replicas. Validate deployed model repair quality, candidate behavior on the actual Agent, runtime configuration, Skill version telemetry, and shared artifact storage in the target environment.

### Real Skill catalog and Trace diagnosis

- With `OPTIMIZATION_WORKSPACE_MOCK` disabled, directory import, version and file reads, ZIP export, verification, and activation use transactional storage. Upload and version creation accept an `Idempotency-Key` to recover the original version on retry. Flow analysis saves the ordered steps extracted from SKILL.md. Skill history reads explicit Skill associations from indexed Traces submitted by the caller. Runs with an explicit numeric version contribute to that version’s usage. Routing decisions, evaluation scores, enterprise sync, and candidate evaluation require their own services. Histories exceeding 2,000 Traces require a dedicated usage index.
- With `DIAGNOSIS_WORKSPACE_MOCK` disabled, Trace diagnosis checks a snapshot saved by the caller for Span counts, failures, unfinished spans, and missing parents, and stores the report. Execution conversations, Agent debugging, and other kinds of evaluation case evidence have separate integrations. In a regular experiment, preview a case’s saved scores and Trace revision and then run the same rule-based diagnosis. If that revision has changed or is unavailable, the page displays an error code.
- Choose scores in an experiment case, then preview and confirm the diagnosis. The diagnosis page shows the saved inputs, outputs, reference answer, scores and evidence revision, along with the progress of the modules that run. The same inputs remain available from the case’s diagnosis history. If a finding is linked to a Skill whose recorded version can be loaded and verified, select the finding and enter any constraints to create a Skill candidate for retesting. Draft generation requires an available model.

## Verify native platform settings

Run `npm run observation:migrate` against an isolated database. Leave the mock flags disabled and sign in with the project token to verify the guide, enrollment, usage, model settings, and the built-in fault-mode catalog.

- To save model credentials or custom headers, configure the same `PLATFORM_SETTINGS_ENCRYPTION_KEY` on all platform instances. Use a standard Base64 encoding of 32 random bytes. Model probes use built-in provider origins or origins listed in `PLATFORM_MODEL_ALLOWED_ORIGINS`, separated by commas.
- The combined installer uses the selected frameworks. Run `node deploy/collectors/build-client-install.mjs <output directory>` to register installers, collectors, and plugins in the same manifest. Point the platform to the new release directory after the build succeeds. The build requires the repository’s Node.js dependencies and Python 3. Claude Code uses native OTLP Logs configuration, and the Dify script runs in its Compose deployment directory. The page shows platform support based on the published files, and clients use `default` automatically.
- Serve built client artifacts from `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` with a version 1 `manifest.json`. Installer entries include `variant`, `platform`, `frameworks` and `path`. Asset entries include `key`, optional `file` and `path`. Paths are relative to the distribution directory. The API returns a stable error code for missing artifacts.
- The document endpoint accepts UTF-8. Configure `PLATFORM_PDFTOTEXT_BINARY` with the absolute path of the installed PDF text extraction utility to parse PDFs containing text.
- Open RAS configuration from the device list, edit the settings, and select **Save and sync**. The device can retrieve the snapshot through its heartbeat for 10 minutes. Request synchronization again if the snapshot expires.
- On the enrolled device, set `DEVICE_CLIENT_URL`, `DEVICE_CLIENT_PROJECT_ID`, `DEVICE_CLIENT_ID`, `DEVICE_CLIENT_TOKEN`, and `DEVICE_RAS_CONFIG_DIRECTORY`. Give each device its own directory. Run `node --import tsx apps/client/cli/sync-ras.ts` to verify the snapshot identity, version, and checksum, write the corresponding `<platform>.json` atomically, and report **Written to the device**. The runtime can report `loaded` through the same receipt endpoint after it loads the file.

From the diagnosis list, open an execution and use the return link to restore the time range, filters, and page. Expand Agent debugging, Skill verification, or flow matching in the execution details. A finished experiment-case report can rerun diagnosis after verifying the original scores and evidence digest.

Skill details link to evaluation for the current version and execution history for the selected Skill. An execution or task ID in the history link locates the record within that Skill.

### Skill generation deployment and acceptance

With `OPTIMIZATION_WORKSPACE_MOCK` disabled, Skill generation persists sessions, settings, messages, and workspace files across instances. Use the selected or active personal model, or configure OpenCode on the server as the fallback. Personal model calls use encrypted credentials and allowed origins from Model configuration. General and Operations apply different prompt instructions. The generated SKILL.md remains editable. Select text in the file editor and choose **Quote selected lines** to include the file path, line range, and a source excerpt in the next message. Attachments must be UTF-8 text, and the model receives bounded excerpts. All instances must use the same shared artifact store to read attachments.

Enable web search after saving a Tavily credential in Model configuration. Tavily receives the first 400 characters of the current request as the query. Attachment excerpts and conversation history are sent only to the model. The built-in text generator runs with tool permissions and interactive answers disabled. Cancellation applies across instances and prevents late responses from overwriting the draft. Republishing identical content returns the same version.

### Standalone Skill optimization and Trace diagnosis conversations

Open an execution in Diagnosis, then select a node in the left panel to inspect its captured inputs, outputs, and errors. Add the node as a conversation reference or reopen previous replies from history.

A standalone Skill optimization session is tied to its selected base version. Review static findings, edit the plan, and use the configured model to generate a draft. Adopting a draft writes and activates a new version and clears the session drafts in one transaction. Another replica can read the messages and replay the adoption result. Workbench candidate publication follows its separate external verification workflow.

Execution diagnosis uses evidence from the selected Trace or subagent. Selected spans must belong to that execution. The conversation uses the account model or platform OpenCode and saves its answer before sending the completion event. Replay the request with the same idempotency key to recover the answer from another replica.

An ordinary experiment report offers 10, 20, 50, or 100 cases per page. Returning from a case restores the selected page size and available page position. In Quality, expand the trend section and select a plotted time bucket to see its executions.

### Configure local accounts and live evaluation

Ordinary device experiments start a fresh OpenCode v2 session with the device’s local configuration and tool permissions. Install the OpenCode collector from the same platform version. Set `DEVICE_OPENCODE_BINARY` to the binary’s absolute path and optionally set `DEVICE_OPENCODE_WORKING_DIRECTORY` to the working directory’s absolute path. The device process’s startup directory is the default. `DEVICE_OPENCODE_CONFIG`, `DEVICE_OPENCODE_MODEL`, and `DEVICE_OPENCODE_AGENT` are optional overrides. A model selected by the experiment takes priority. OpenCode uses its local defaults for omitted settings.

The long-running worker uses the project's Node.js `ws` dependency and its device Bearer credential to open a WebSocket at `/v1/projects/{projectId}/clients/{clientId}/commands`. The platform pushes the complete command after persisting it. The device saves the command locally, then uses the existing HTTP endpoints to acknowledge and return the result. On reconnect the worker signals readiness so unacknowledged commands can be delivered after their lease expires. The `--once` option uses HTTP to check and process up to one command. A reverse proxy must forward the WebSocket Upgrade headers for the command path and keep the connection open beyond the 30-second heartbeat interval. Verify a `101` response separately from HTTP reachability. Use HTTPS/WSS for non-loopback addresses.

The device returns the captured OTLP Trace in the existing command result. The experiment report opens the root Agent, child Agents, model calls, and tools recorded during that same session. If the device process is interrupted after starting a command and has no saved result, it reports the interruption on restart to avoid running the tools again. Cancelling the experiment stops platform-side scoring. The device process ends according to its local timeout or shutdown.

Built-in evaluators are versioned in `extensions/evaluation/evaluators/registry.json`. When scoring an existing Trace or running a device that produces Trace evidence, trajectory evaluators read the pinned snapshot through the evaluation interface. Server execution targets that only return text use result evaluators. Model judges use the experiment owner’s configuration or the deployment model. Turn rules, Skill triggers, and fault detection are left unscored when their required evidence is unavailable.

Choose a single group or LLM comparison in the basic configuration. For a single group, use Trace source to select existing Traces or generate Traces by running an Agent. When selecting existing Traces, you can turn on Watch mode. It requires a specific Agent and can start with or without an initial selection. It picks up completed Traces after watching starts. The experiment list shows a separate Watching badge beside the execution status and refreshes the current page while it contains an active watch. Stop watching from the experiment report. For LLM comparison, select two different models for the same Agent. The service pairs comparable Traces by input. Optionally select a dataset in the basic configuration to supply reference answers for matching inputs. The report shows group averages and paired, unpaired, and incomparable records.

For standalone accounts, set `PLATFORM_LOCAL_ACCOUNT=1` and use the platform's HTTPS origin for `PLATFORM_LOCAL_ACCOUNT_ORIGIN`. Configure the same `PLATFORM_LOCAL_ACCOUNT_ADMIN` and shared database on each replica. Supply the initial password through `PLATFORM_LOCAL_ACCOUNT_PASSWORD`. In Account Management, select the account and confirm the password reset or deactivation in the dialog. This guide ends with the configuration for external sign-in.

For a local preview, opt in with `PLATFORM_LOCAL_ACCOUNT_ALLOW_HTTP_LOOPBACK=1` and set `PLATFORM_LOCAL_ACCOUNT_ORIGIN` to the browser origin, such as `http://127.0.0.1:4311`. The HTTP origin must use `localhost`, `127.0.0.1`, or `[::1]`. Set the API's `OBS_HOST` to `127.0.0.1` or `::1` and bind the Web server and any reverse proxy to loopback as well. Use HTTPS for other account deployments.

Dataset generation uses indexed Traces with complete input and output. If generation fails, choose the cleanup action to remove the unpublished dataset and return to the same configuration. Imported Skill scores are available in subsequent framework execution records. Quality reports show recorded execution metrics and persisted trajectory scores. Executions without scores remain unscored. Evaluation configuration uploads accept UTF-8 text and PDFs with a text layer. Reparsing evaluation configurations and backfilling routing fields use the configured model. A failed operation returns a diagnostic ID in the saved status or per-item result.

To run an Agent, choose a published dataset version and select the cases to run. Expected answers previews the references for the selected cases. REST and Core callers can use `plan.caseIds` to select 1 to 100 cases in that version. Omit the field to run the full version. To score existing Traces, a dataset is optional. The run pins each selected Trace’s input and output. Add references individually or import them from another dataset. The last step shows evidence coverage and evaluator availability.

After an ordinary experiment finishes, use its result details to rescore an individual result with saved output or rerun a case with the original executor version. Repeating a request with the same idempotency key recovers the same job receipt. For an execution result without saved output, rerun the case to execute the Agent again. The case details show the job state and failure identifier.

In a case detail page, expand an evaluator card in Result evaluation or Trajectory evaluation to review the evidence or scoring items, rescore the result, adjust its score, or leave a comment. Case-level comments appear at the bottom. Use Case diagnosis in the toolbar to select scoring results and preview the diagnosis input before starting.

### Optimization candidates and enterprise Skills

A candidate stores both the base and draft snapshots. Score-only retests require two recorded outputs. Each output must identify the `evaluation.case.id`, the exact dataset `input`, and its `skill.digest`. Execute-and-score retests run the two pinned snapshots against the same dataset and evaluators. A passing candidate can be published as a version awaiting external verification. After verifying it, activate the version in a separate action.

Enterprise sync uses `ORG_SKILL_LIST_URL`, `ORG_SKILL_DOWNLOAD_URL` with an `{id}` placeholder, and an optional `ORG_SKILL_TOKEN`. Add any allowed archive origins to `ORG_SKILL_ARCHIVE_ORIGINS`. The platform imports the real version ZIP and reuses the stored version for repeated syncs of identical content. The sync state is shared across platform replicas.

### Synchronize Skills and delete Traces

Set `OBSERVATION_OPENCODE_SKILL_DIRECTORY` to an absolute path shared by the platform replicas. The service isolates projects and callers and updates the managed link after the entire Skill version has been written. The capture proxy selects a matching model and protocol from the caller's own model configuration.

Deletion checks the caller's ownership of every selected Trace. Deleting a subagent keeps the other spans. Live queries hide deleted data after the transaction commits and a worker cleans up the ClickHouse projections. A raw receipt containing deleted data can no longer be downloaded. Remaining Traces in a mixed receipt can still be exported individually. Pinned historical evaluation snapshots remain available.

### Deploy a standalone reliability worker

Set `PLATFORM_FAULT_WORKER_ID` and a dedicated `PLATFORM_FAULT_WORKER_TOKEN` on the platform. Mount the release directory at `PLATFORM_FAULT_DISTRIBUTION_DIRECTORY`. The platform serves the installation file from `setup.sh` and the scenario instructions from `skills/<scenario>/SKILL.md`. Platform replicas share the transactional database and worker configuration.

On an isolated test host, set `FAULT_WORKER_PLATFORM_URL`, `FAULT_WORKER_PROJECT_ID`, `FAULT_WORKER_ID`, and the matching `FAULT_WORKER_TOKEN`. Use HTTPS between hosts. Set `FAULT_WORKER_RUNNER` to the absolute path of the installed runner. Point `FAULT_WORKER_INVENTORY` to the worker's inventory file. Each platform entry declares `ready`, `agents`, and `models`. List entries contain an `id` and a `label`.

Under `FAULT_WORKER_WORKSPACE_ROOT`, create one subdirectory per available workspace. The default choice uses the `default` subdirectory. In the platform, enter only the subdirectory name. Set `FAULT_WORKER_OUTPUT_DIRECTORY` to a separate directory. Run `node --import tsx apps/client/cli/execute-reliability.ts`, check that the worker appears online, and select an Agent and model from the reported inventory. The worker reads results from the current run directory and stops local execution if it loses its lease.

When the run reports an associated session, the platform can read the interactions and RAS events recorded for that session. Both replicas can read the same evidence. The worker's submitted content remains available when no collector data is associated.

The dual-replica tests used a temporary release directory and a local test runner to verify distribution downloads, workspace selection, claims and takeover, collector and RAS evidence readback, stop, and rerun. Validate the released runner, Agent, and scenario artifacts in the target environment.


### Run independent, Skill trigger, and grayscale evaluations

- The Skill static evaluation page shows six analysis criteria. The current scanner scores structure and security. Select a version to start or repeat a scan or open optimization for that version.
- Configure a model that supports tool calling for Skill trigger evaluation. Save, upload, or generate trigger cases, then select the Skill and dataset versions, the attempts per case, and the trigger threshold. The page defaults to the active Skill version unless the link specifies a valid version. Reloading keeps the selection, and the history follows the selected version. The platform computes scores from the model’s Skill tool selection events. Workbench-generated datasets use the `should_trigger` label and can be selected in the Workbench trigger workflow.
- Independent jobs can score a Trace snapshot saved by the current caller or run a configured Agent before scoring. Trace rejudging also needs an outcome configuration that matches the recorded query. Recorded Grayscale cases rely on the Skill version explicitly recorded in the Trace. Dataset-based tasks execute each selected Skill version separately and retain its output. Retrying scoring uses that saved output. Rerunning a case uses the pinned executor version.
- Ordinary Trace-scoring experiments can append cases from their pinned dataset. A rescan only finds the caller's newly reported Traces with a unique matching case input. Deleting an active experiment revokes write access and leaves a pending cancellation until its execution lease expires. Removing an individual case deletes its scores and related feedback. If you remove the last case on the final page, the report returns to the previous page that still has cases.
- Run `node --test test/ST/evaluation-specialized-native.test.mjs` with mocks disabled against two server instances and isolated PostgreSQL and ClickHouse. Set `EXPERIMENT_TEST_OPENCODE_BINARY` for `test/ST/experiment-multi-instance.test.mjs` to also verify independent Agent execution, cancellation across instances, and a two-version Grayscale run. Both suites use a local model protocol endpoint.


### Configure external identity, task model capture, and Agent interaction

Run `npm run observation:migrate` first. Give each replica the same platform settings and transactional database.

| Capability | Configuration and usage |
| --- | --- |
| Organization sign-in | Set `PLATFORM_EXTERNAL_LOGIN_MODE` to `organization` and `PLATFORM_EXTERNAL_LOGIN_ORIGIN` to the platform HTTPS origin. Configure `PLATFORM_ORGANIZATION_LOGIN_URL` and `PLATFORM_ORGANIZATION_USERINFO_URL`. The platform sends only the cookie named in `PLATFORM_ORGANIZATION_COOKIE` to the user-info endpoint and reads its stable user ID. The login endpoint receives the platform callback URL in a query parameter named `returnTo` by default. Override the name with `PLATFORM_ORGANIZATION_RETURN_PARAMETER`. |
| IDaaS sign-in | Set `PLATFORM_EXTERNAL_LOGIN_MODE` to `idaas_oauth` and configure the platform HTTPS origin. Register the full HTTPS URL for `/v1/auth/idaas-oauth/callback` in the identity provider. Set `PLATFORM_OIDC_ISSUER`, `PLATFORM_OIDC_AUTHORIZE_URL`, `PLATFORM_OIDC_TOKEN_URL`, `PLATFORM_OIDC_JWKS_URL`, `PLATFORM_OIDC_CLIENT_ID`, and `PLATFORM_OIDC_CLIENT_SECRET`. The provider must support authorization codes, PKCE S256, client credentials in the token request form, and RS256 ID tokens. Use `PLATFORM_OIDC_SCOPE` to request extra scopes and `PLATFORM_OIDC_ALLOWED_GROUPS` for a comma-separated list of allowed groups. Apply any existing region requirements in the tenant before issuing tokens or map them to a verified group policy. |
| Task model capture | Select an active model in the caller's model settings. Use a bearer credential to call `/v1/projects/{projectId}/platform/task-proxy/{taskId}/start`. Forward calls to `v1/chat/completions` or `v1/messages`. Call `/end` to archive the recorded calls and receive a Trace receipt. For a device credential, the registered device first acknowledges the command matching the task ID. Set `PLATFORM_TASK_MODEL_DEVICE_CONFIG_ID` to the model configuration owned by the platform operator account. |
| Agent interaction | Set `PLATFORM_INTERACTIVE_OPENCODE_ORIGIN` to the isolated OpenCode V1 HTTP service. Set a dedicated `PLATFORM_INTERACTIVE_OPENCODE_PASSWORD`. The username defaults to `opencode` and can be set with `PLATFORM_INTERACTIVE_OPENCODE_USERNAME`. Answer a question or approve a read when asked in a Skill generation session. An expired interaction returns a diagnostic ID. The interaction adapter uses the V1 protocol. Configure the built-in CLI text execution independently. |

Choose standalone accounts, organization sign-in, or IDaaS for each deployment. The isolated system tests use local HTTPS protocol services for identity and interactions. The project model capture test verifies live HTTP streaming and Trace readback from ClickHouse. Run `node --import tsx --test test/ST/platform-external-identity.test.mjs` and `node --import tsx --test test/ST/platform-local-accounts.test.mjs`. Validate the target tenant, actual OpenCode server, and registered device in the deployment environment.

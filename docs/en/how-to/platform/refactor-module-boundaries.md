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

## Use persisted observation data

Create the target PostgreSQL database, then run `npm run observation:migrate` from one deployment process. Configure the same PostgreSQL, ClickHouse and shared artifact directory for each platform instance. Use `GET /health` for process liveness and `GET /ready` to gate traffic on readable database tables. The latter returns a correlated 503 error while dependencies are unavailable. With the observation browser, archive, tag and ingestion Mock flags disabled, Trace search, Agent Overview, Fleet and Version Analysis read indexed Traces. PostgreSQL stores the tag catalog and bindings. Session details show stored messages and spans.

### Trace access

Regular accounts can view and export their own Trace data and download their own raw receipts. Project administrators can read all data in the project. When multiple accounts contribute to the same Trace ID, each regular account sees only the spans it owns. PostgreSQL determines which indexed receipts the requester can read. ClickHouse searches and paginates the browser list and calculates dashboard aggregates over those receipts.

Foundation selects the configured providers. The built-in defaults are `postgresql` for transactions, `clickhouse` for analytics, `filesystem` for artifacts, and `memory` for the bounded per-process cache. The corresponding variables are `OBS_TRANSACTIONAL_ADAPTER`, `OBS_ANALYTICAL_ADAPTER`, `OBS_ARTIFACT_ADAPTER`, and `OBS_CACHE_ADAPTER`. Replicas share the databases and artifact directory.

RAS delivery IDs deduplicate events within a project and task. The execution details and reliability dashboard display reported faults and recovery evidence for matching indexed tasks. RAS deletion reports the number of removed events. The artifact store retains received OTLP logs and metrics.

Use `PATCH /v1/projects/{projectId}/observation/data` with an execution ID or an unambiguous task ID to save an execution's display query, label, or feedback. These annotations appear in the caller's browser and query results. Trace details and exports retain the collected evidence.

Set `OBSERVATION_LANGFUSE_PUBLIC_KEY` and a dedicated `OBSERVATION_LANGFUSE_SECRET_KEY` to receive OTLP JSON or gzipped JSON over HTTPS. Run `node --test test/ST/observation-indexed-no-mock.test.mjs` to verify indexed data, tags and ingestion across two instances.

Framework clients submit interactions to `/v1/projects/{projectId}/observation/ingest/upload` with project capture credentials and use the returned `upload_id` to open the Trace. OpenCode signals a finished session using `/ingest/opencode/session-complete`. Claude supplements are stored on arrival and become Trace details when the caller submits the matching session. These records use the same OTLP storage and indexing path.

Goal Plus collectors use project capture credentials to submit source fingerprints and snapshots to `POST /v1/projects/{projectId}/observation/goal-plus/snapshots`. The receipt reports duplicate snapshots, and an older goal revision leaves the newer revision intact. Use the same project and identity to view goals, runs, candidates, and iterations. Correlation reads that identity's indexed Traces. After late Trace delivery, use `POST /v1/projects/{projectId}/observation/goal-plus/relink` to refresh the counts. The collaboration page shows orchestration links and opens the Traces behind resolved nodes. [Snapshot contract](../../../../apps/server/rest-interfaces/observation-ingestion.openapi.json)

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

The batch workspace can execute selected cases from a pinned dataset revision or score existing Traces. Manual scoring and rescores reuse saved output. Ordinary experiments can select an eligible enrolled OpenCode device and one of its declared models. Benchmark reports support static HTML preview and original downloads. Case diagnosis uses recorded scores and artifacts, plus a pinned Trace when available.

## Run native Workbench evaluation and Agent Debug

Workbench Skill A/B experiments run selected dataset cases or reuse the inputs of existing Traces. Each enabled group uses a pinned Skill version. The report shows both groups and lets you rerun a single group for a case.

Run `npm run observation:migrate`. Platform replicas share PostgreSQL, ClickHouse, and artifact storage. Leave `EVALUATION_WORKBENCH_MOCK`, `OPTIMIZATION_WORKSPACE_MOCK`, `DIAGNOSIS_AGENT_DEBUG_MOCK`, and `DIAGNOSIS_DEBUG_WORKBENCH_MOCK` disabled.

1. Bind a registered Skill version in Workbench and run the static evaluation. Start AI repair from the blocking findings. Repair uses the account's active model or the configured platform OpenCode runtime. The workbench stores the original findings and candidate files. Reload the workbench to reopen a repair associated with the current evaluation.
2. Retest the candidate with the same static rules. A passing candidate for a registered Skill can be published as a version pending external verification. Verify and activate it in separate actions.
3. Start a use-case evaluation with an indexed Trace and a registered evaluator. With OpenCode configured, it can also run use cases with a pinned Skill snapshot. Watch Mode adds newly indexed Traces owned by the caller when the Skill name, version, and case input match. Stopping Watch Mode preserves recorded results.
4. Start Agent Debug from a Trace or the diagnosis workspace. The report stores recorded Span and RAS evidence for cross-instance reads and import. Rule-based reports work with no model configured. Model analysis and Skill review require suitable evidence and a configured model. Debug Workbench execution requires platform OpenCode.

The isolated acceptance tests use two platform replicas. Validate deployed model repair quality, candidate behavior on the actual Agent, runtime configuration, Skill version telemetry, and shared artifact storage in the target environment.

### Real Skill catalog, Trace diagnosis, and Agent Console

- With `OPTIMIZATION_WORKSPACE_MOCK` disabled, directory import, version and file reads, ZIP export, verification, and activation use transactional storage. Upload and version creation accept an `Idempotency-Key` to recover the original version on retry. Flow analysis saves the ordered steps extracted from SKILL.md. Skill history reads explicit Skill associations from indexed Traces submitted by the caller. Runs with an explicit numeric version contribute to that version’s usage. Routing decisions, evaluation scores, enterprise sync, and candidate evaluation require their own services. Histories exceeding 2,000 Traces require a dedicated usage index.
- With `DIAGNOSIS_WORKSPACE_MOCK` disabled, Trace diagnosis checks a snapshot saved by the caller for Span counts, failures, unfinished spans, and missing parents, and stores the report. Execution conversations, Agent debugging, and other kinds of evaluation case evidence have separate integrations. In a regular experiment, preview a case’s saved scores and Trace revision and then run the same rule-based diagnosis. If that revision has changed or is unavailable, the page displays an error code.
- With `PLATFORM_AGENT_RUNTIME_MOCK` disabled, Agent Console uses the same operator-configured OpenCode runtime described above. The built-in OpenCode CLI uses the configured model with tools and plugins disabled. Unavailable, cancelled, and failed runs return their error codes. Stream returns the actual completed output and a terminal event. The runtime preference and latest 24 jobs are stored in the transactional database. Each account runs one job at a time.

## Verify native platform settings

Run `npm run observation:migrate` against an isolated database. Leave the mock flags disabled and sign in with the project token to verify the guide, enrollment, usage, model settings, and the built-in fault-mode catalog.

- To save model credentials or custom headers, configure the same `PLATFORM_SETTINGS_ENCRYPTION_KEY` on all platform instances. Use a standard Base64 encoding of 32 random bytes. Model probes use built-in provider origins or origins listed in `PLATFORM_MODEL_ALLOWED_ORIGINS`, separated by commas.
- Serve built client artifacts from `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` with a version 1 `manifest.json`. Installer entries include `variant`, `platform`, `frameworks` and `path`. Asset entries include `key`, optional `file` and `path`. Paths are relative to the distribution directory. The API returns a stable error code for missing artifacts.
- The document endpoint accepts UTF-8. Configure `PLATFORM_PDFTOTEXT_BINARY` with the absolute path of the installed PDF text extraction utility to parse PDFs containing text.
- Open RAS configuration from the device list, edit the settings, and select **Save and sync**. The device can retrieve the snapshot through its heartbeat for 10 minutes. Request synchronization again if the snapshot expires.
- On the enrolled device, set `DEVICE_CLIENT_URL`, `DEVICE_CLIENT_PROJECT_ID`, `DEVICE_CLIENT_ID`, `DEVICE_CLIENT_TOKEN`, and `DEVICE_RAS_CONFIG_DIRECTORY`. Give each device its own directory. Run `node --import tsx apps/client/cli/sync-ras.ts` to verify the snapshot identity, version, and checksum, write the corresponding `<platform>.json` atomically, and report **Written to the device**. The runtime can report `loaded` through the same receipt endpoint after it loads the file.

### Skill generation deployment and acceptance

With `OPTIMIZATION_WORKSPACE_MOCK` disabled, Skill generation persists sessions, settings, messages, and workspace files across instances. Use the selected or active personal model, or configure OpenCode on the server as the fallback. Personal model calls use encrypted credentials and allowed origins from Model configuration. General and Operations apply different prompt instructions. The generated SKILL.md remains editable. Attachments must be UTF-8 text, and the model receives bounded excerpts. All instances must use the same shared artifact store to read attachments.

Enable web search after saving a Tavily credential in Model configuration. Tavily receives the first 400 characters of the current request as the query. Attachment excerpts and conversation history are sent only to the model. The built-in text generator runs with tool permissions and interactive answers disabled. Cancellation applies across instances and prevents late responses from overwriting the draft. Republishing identical content returns the same version.

### Standalone Skill optimization and Trace diagnosis conversations

A standalone Skill optimization session is tied to its selected base version. Review static findings, edit the plan, and use the configured model to generate a draft. Adopting a draft writes and activates a new version and clears the session drafts in one transaction. Another replica can read the messages and replay the adoption result. Workbench candidate publication follows its separate external verification workflow.

Execution diagnosis uses evidence from the selected Trace or subagent. Selected spans must belong to that execution. The conversation uses the account model or platform OpenCode and saves its answer before sending the completion event. Replay the request with the same idempotency key to recover the answer from another replica.

### Configure local accounts and live evaluation

For standalone accounts, set `PLATFORM_LOCAL_ACCOUNT=1` and use the platform's HTTPS origin for `PLATFORM_LOCAL_ACCOUNT_ORIGIN`. Configure the same `PLATFORM_LOCAL_ACCOUNT_ADMIN` and shared database on each replica. Supply the initial password through `PLATFORM_LOCAL_ACCOUNT_PASSWORD`. Use the existing account settings to rotate passwords or disable accounts. This guide ends with the configuration for external sign-in.

Dataset generation uses indexed Traces with complete input and output. Imported Skill scores are available in subsequent framework execution records. Quality reports show recorded execution metrics and persisted trajectory scores. Executions without scores remain unscored. Evaluation configuration uploads accept UTF-8 text and PDFs with a text layer. Reparsing evaluation configurations and backfilling routing fields use the configured model. A failed operation returns a diagnostic ID in the saved status or per-item result.

After an ordinary experiment finishes, use its result details to rescore an individual result with saved output or rerun a case with the original executor version. Repeating a request with the same idempotency key recovers the same job receipt. For an execution result without saved output, rerun the case to execute the Agent again. The case details show the job state and failure identifier.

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

- Configure a model that supports tool calling for Skill trigger evaluation. Save, upload, or generate trigger cases, then select the Skill and dataset versions, the attempts per case, and the trigger threshold. The platform computes scores from the model’s Skill tool selection events. Workbench-generated datasets use the `should_trigger` label and can be selected in the Workbench trigger workflow.
- Independent jobs can score a Trace snapshot saved by the current caller or run a configured Agent before scoring. Trace rejudging also needs an outcome configuration that matches the recorded query. Recorded Grayscale cases rely on the Skill version explicitly recorded in the Trace. Dataset-based tasks execute each selected Skill version separately and retain its output. Retrying scoring uses that saved output. Rerunning a case uses the pinned executor version.
- Ordinary Trace-scoring experiments can append cases from their pinned dataset. A rescan only finds the caller's newly reported Traces with a unique matching case input. Deleting an active experiment revokes write access and leaves a pending cancellation until its execution lease expires. Removing an individual case deletes its scores and related feedback.
- Run `node --test test/ST/evaluation-specialized-native.test.mjs` with mocks disabled against two server instances and isolated PostgreSQL and ClickHouse. Set `EXPERIMENT_TEST_OPENCODE_BINARY` for `test/ST/experiment-multi-instance.test.mjs` to also verify independent Agent execution, cancellation across instances, and a two-version Grayscale run. Both suites use a local model protocol endpoint.


### Configure external identity, task model capture, and Agent interaction

Run `npm run observation:migrate` first. Give each replica the same platform settings and transactional database.

| Capability | Configuration and usage |
| --- | --- |
| Organization sign-in | Set `PLATFORM_EXTERNAL_LOGIN_MODE` to `organization` and `PLATFORM_EXTERNAL_LOGIN_ORIGIN` to the platform HTTPS origin. Configure `PLATFORM_ORGANIZATION_LOGIN_URL` and `PLATFORM_ORGANIZATION_USERINFO_URL`. The platform sends only the cookie named in `PLATFORM_ORGANIZATION_COOKIE` to the user-info endpoint and reads its stable user ID. The login endpoint receives the platform callback URL in a query parameter named `returnTo` by default. Override the name with `PLATFORM_ORGANIZATION_RETURN_PARAMETER`. |
| IDaaS sign-in | Set `PLATFORM_EXTERNAL_LOGIN_MODE` to `idaas_oauth` and configure the platform HTTPS origin. Register the full HTTPS URL for `/v1/auth/idaas-oauth/callback` in the identity provider. Set `PLATFORM_OIDC_ISSUER`, `PLATFORM_OIDC_AUTHORIZE_URL`, `PLATFORM_OIDC_TOKEN_URL`, `PLATFORM_OIDC_JWKS_URL`, `PLATFORM_OIDC_CLIENT_ID`, and `PLATFORM_OIDC_CLIENT_SECRET`. The provider must support authorization codes, PKCE S256, client credentials in the token request form, and RS256 ID tokens. Use `PLATFORM_OIDC_SCOPE` to request extra scopes and `PLATFORM_OIDC_ALLOWED_GROUPS` for a comma-separated list of allowed groups. Apply any existing region requirements in the tenant before issuing tokens or map them to a verified group policy. |
| Task model capture | Select an active model in the caller's model settings. Use a bearer credential to call `/v1/projects/{projectId}/platform/task-proxy/{taskId}/start`. Forward calls to `v1/chat/completions` or `v1/messages`. Call `/end` to archive the recorded calls and receive a Trace receipt. For a device credential, the registered device first acknowledges the command matching the task ID. Set `PLATFORM_TASK_MODEL_DEVICE_CONFIG_ID` to the model configuration owned by the platform operator account. |
| Agent interaction | Set `PLATFORM_INTERACTIVE_OPENCODE_ORIGIN` to the isolated OpenCode V1 HTTP service. Set a dedicated `PLATFORM_INTERACTIVE_OPENCODE_PASSWORD`. The username defaults to `opencode` and can be set with `PLATFORM_INTERACTIVE_OPENCODE_USERNAME`. Answer a question or approve a read when asked in Agent Console or a Skill generation session. An expired interaction returns a diagnostic ID. The interaction adapter uses the V1 protocol. Configure the built-in CLI text execution independently. |

Choose standalone accounts, organization sign-in, or IDaaS for each deployment. The isolated system tests use local HTTPS protocol services for identity and interactions. The project model capture test verifies live HTTP streaming and Trace readback from ClickHouse. Run `node --import tsx --test test/ST/platform-external-identity.test.mjs` and `node --import tsx --test test/ST/platform-local-accounts.test.mjs`. Validate the target tenant, actual OpenCode server, and registered device in the deployment environment.

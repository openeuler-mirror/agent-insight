---
title: "Harbor Benchmark evaluation protocol"
description: "Original Harbor Tasks, client-side execution and verification, and result delivery."
keywords: ["Agent Insight", "Benchmark", "Harbor", "evaluation protocol", "job dispatch"]
changefreq: "monthly"
---

The experiment wizard lists the Agents reported by clients. Choosing a Benchmark dataset keeps the selected Agent. After selecting a client, model and cases, continue to environment preparation to check whether that client can run the task.

For a client-reported OpenCode Agent such as `build`, the client mounts the compatible client executable or caches the matching Linux release. The selected Agent, user plugins, and local MCP servers run in the task sandbox with a separate session and writable state for each trial. The client converts the recorded ATIF trajectory for upload.

For `opencode-v2`, the model dropdown lists enabled models from OpenCode on the selected client. Insight saves the `provider/model` ID. At execution time the client resolves that model's provider, endpoint, and API key locally and supplies the connection to the task sandbox. Custom endpoints must be reachable from the sandbox. Providers that depend on a host login session require a usable API key for sandbox execution.

For `xiaoo`, the client reads the model from the local `[llm]` configuration or its enabled active profile. It uses the configured endpoint and authenticates with the mounted credential store or the environment variable named by `api_key_env`. For personal `jiuwenswarm`, the client discovers uniquely named OpenAI-compatible or Anthropic models with an endpoint and a usable API key through the personal Gateway's `models.list`. Both clients resolve the chosen connection again before starting Harbor.

The client runs the Agent and Verifier in one Harbor Trial. [Deployment requirements](../../../zh/how-to/evaluation/benchmarks/deploy-services.md)

When a selected client needs preparation, clicking **Next** after configuring answers in the Benchmark experiment wizard starts the download. On a host with a reachable Docker engine, the client installs the pinned execution CLI into an isolated directory using `uv` or Python 3.12 or newer. The wizard shows progress, continues after verification, and explains how to retry if installation fails. Later experiments reuse the runtime.

## Download mirrors and concurrency

The execution client maps three `mirrors.common` settings in `executor.yaml` to download tools. `pypiIndexUrl` sets `PIP_INDEX_URL` and `UV_DEFAULT_INDEX` for Python packages. `uvReleaseBaseUrl` sets `UV_INSTALLER_GITHUB_BASE_URL` for compatible uv installers. `pythonInstallMirror` sets `UV_PYTHON_INSTALL_MIRROR` for CPython downloads.

The experiment wizard sets concurrency for a single experiment. In the platform’s `platform.local.yaml`, `benchmarks.scheduling.maxPendingEvaluations` and `maxPendingEvaluationsPerUser` limit the number of cases occupying scheduling slots across the platform and per user. Their defaults are 256 and 128. The platform’s `evaluator.local.yaml` sets `maxConcurrency` for validating uploaded Trial results, with a default of 1.

## Client trial and result delivery

The execution client reuses a local virtual environment after verifying both the Harbor CLI version and the version of Harbor importable by its Python. If either check fails, the client prepares a fresh environment using the pinned Harbor version. Task preparation and execution use the same pair of executables.

Import a single Harbor Task directory or a directory containing Tasks. The platform indexes their instructions and identifiers and dispatches the complete selected Task from its stored snapshot. The client calls `harbor run` once with the selected Agent and model. Harbor uses the Task's own verifier and sandbox settings.

The client uploads `answer.zip` with the original Trial result, verifier output, collected artifacts and available trajectory. The platform validates the receipt and digest and publishes the native rewards and evidence. When the SWE-bench Verified verifier log shows a dependency download timeout and no grading report was produced, the case shows a scoring failure with the reason and retains the log. The average excludes that case. A completed evaluation with a negative verdict still scores zero. The Case table shows overall, result and trajectory scores using the same aggregation as ordinary experiments. The Benchmark evaluator contributes to the result score. Selected supplemental evaluators use the trace from the same attempt and contribute to their own categories. Supplemental evaluation can wait for a trace upload until ingestion completes or the wait expires. A Case retry creates a new Run and Trial, linked to the previous attempt.

Select the client-reported OpenCode Agent, such as `build` or `plan`, and model, then choose the Benchmark cases and continue to environment preparation. This step checks Docker, the execution runtime, and whether the selected Agent can run the Benchmark. On dispatch, Insight maps the selected OpenCode Agent to the internal `opencode-host.<Agent ID>` dispatch identifier. Environment preparation requires a mount configuration. For local Docker tasks, the client mounts a compatible executable or caches the same OpenCode release for the task's Linux architecture. Each trial starts OpenCode inside the sandbox and checks its version there.

The client prepares the selected Agent, permissions, commands, skills, user plugins and local MCP configuration. Local plugins that import `@opencode-ai/plugin` reuse the client’s installed package and its SDK dependencies. The plugin entry point must support the selected OpenCode version. Local MCP servers start in the task workspace and use dependencies available inside the sandbox. Pin package plugins to an exact version or Git commit. Before the prompt reaches the model, the client checks that the selected Agent is registered, the configured local plugins are active, and enabled MCP servers are connected. It also checks for other plugin load failures reported by OpenCode. If any check fails, the client stops the attempt and reports the component name. Successful attempts record the loaded tools in the answer receipt.

The client also passes explicit OpenCode `websearch` settings to the sandbox. OpenCode 2.x has no default search provider. Without a `websearch` setting, the agent's first web search opens a provider selection form; an unattended run cancels the form, the search fails, and the CLI exits with code `1` even after a successful answer. An interactive provider selection is stored in local state, which the trial's fresh session directory cannot reuse.

For evaluations that use web search, such as GAIA, pin a provider in the execution host's OpenCode configuration:

```json
{ "websearch": { "provider": "exa" } }
```

OpenCode 2.2.0 ships the providers `exa`, `firecrawl`, `parallel` and `tavily`. Without `EXA_API_KEY`, `exa` uses Exa's public MCP endpoint (`https://mcp.exa.ai/mcp`), so the sandbox only needs internet access. The other providers need their own API keys (`FIRECRAWL_API_KEY`, `PARALLEL_API_KEY`, `TAVILY_API_KEY`) to be available in the sandbox. For tasks that do not require web search, set `"websearch": false`. OpenCode 1.x enabled Exa through `OPENCODE_ENABLE_EXA=true`; 2.x no longer reads that variable.

When a task starts with a locally configured command such as `/aet-doc 你好`, the client resolves its Markdown or JSON definition, renders its text template with `$ARGUMENTS`, and uses the primary Agent declared by the command. Templates with shell expansion, positional parameters, background execution, or a model override fail before the prompt is sent.

During environment preparation, the client copies Markdown command links that resolve within the same OpenCode configuration directory into the sandbox under their original command names. It logs broken links and links outside that directory. If the task invokes such a command and no usable definition is available, preparation reports the command name and the reason.

For compatible single-container tasks on local Linux Docker, the client caches Claude Code 2.1.296 and OpenCode 2.2.0 by sandbox architecture (amd64 or arm64). It verifies each downloaded npm package and mounts the executable read-only. Environments without local mounts must provide the corresponding pinned binary in the task image. The existing `opencode` selection uses Harbor’s built-in adapter. The manual `answer` command accepts `--harness-cache <directory>` to enable caching.

### Client xiaoO

When a credential store is present next to the active configuration, the client mounts that file read-only next to the sandbox configuration. The xiaoO CLI authenticates directly. Tools in the same sandbox can read the mounted store. For configurations that use only an environment variable, the client passes the configured model credential to the task process. After a successful run, the Case submission includes the final CLI response event in `xiaoo-response.json`.

Benchmark uses the xiaoO Agent reported by the selected client, currently `defaultagent`. During preparation, the client resolves the local executable and version and checks the selected model. With matching local Linux Docker architecture, it mounts the executable and per-run configuration read-only. A macOS client or a different sandbox architecture requires a verified Linux build of the same version. The client currently has checksum metadata for the official 0.3.0 RPMs. The sandbox checks the version and SHA-256 of the mounted executable before running it.

The client reads `XIAOO_CONFIG` or the default xiaoO configuration and stages user hooks, MCP settings, and referenced local assets. It adds the Insight Trace Collector and starts xiaoO inside the task sandbox with a separate session directory, passing the full task instruction through `--prompt`. MCP interpreters and other dependencies must be available in the task environment. The platform checks the Agent, version, and binary source when it accepts the result.

For enabled hooks, the client mounts plugin directories read-only so entry points can load sibling modules. Standalone manifests in a shared configuration directory retain file-level staging. Before xiaoO starts, the adapter checks recognizable interpreters inside the task sandbox. Hooks that invoke Node use the image’s working Node first, with a matching Linux executable from the client as a fallback. This requires no per-task npm or pip installs. Programs started dynamically by a plugin must also work inside the sandbox.

A task beginning with `/name arguments` can use a client template from `~/.xiaoo/commands/<name>.md`, including a symlink to an installed plugin template. Following xiaoO’s interactive client convention, the adapter removes Markdown frontmatter and appends the arguments after a blank line. It sends the expanded text to the selected Agent through the one-shot CLI. Ordinary prompts and unregistered commands pass through verbatim. The xiaoO 0.1.0 one-shot CLI does not emit the interactive `command.before` event. Plugins that depend on that event require an entry point that carries command context.

### Reliability perturbations

A dispatch can carry a `reliability` request: `{"condition": ..., "perturbTools": [...], "maxInjections": n}`. `condition` is required and is `normal` or a perturbation such as `tool-timeout` or `text-envelope`. `perturbTools` defaults to `["*"]` and `maxInjections` to 1. On the command line, pass it to `dispatch` or `dispatch-bundle` as `--reliability '<JSON>'`; it is stored unchanged in `request.json`. Only the mounted local OpenCode v2 supports it; other Agents fail before answering.

The client then runs `reliability.agents:ReliableOpenCodeMounted` and passes the condition, its rules and the task's answer budget with `--ak`. During configuration the Agent starts a hook service in the task sandbox, which needs `python3` (Harbor installs it when missing). The perturbation bridge loads after the user's plugins, and the inventory check confirms it is active like any other plugin. Perturbations apply to the main session only. A denied call does not run, and the model reads the injected error. A replaced result rewrites the text output. Every model-visible tool result is reported by fingerprint before it reaches the model.

Output replacement matches model-visible text. OpenCode Code Mode child tool callbacks are still logged, and only the enclosing `execute` result is eligible for replacement.

`benchmark.py reliability-catalog` prints the perturbation catalog: the classes, each class's default subtypes, and the defaults, with `version` fingerprinting all of them.

The submission adds `submission/reliability/` with `hooks.jsonl`, `reliability-hook-settings.json` and `summary.json`; `summary.json` also carries the metric inputs `tools`, `complete` and `agentSeconds`. `run.json` adds `reliabilityEvidence` with `strict`, `decided`, `applied`, `modelFeedbackConfirmed` and `providerErrors`. `receive` returns the current evidence from `summary.json`, excluding `rules` and the legacy `confidence` field, and rejects a reliability submission that has no evidence. When a reliability trial carries an exception whose `exception_info.policy.has_valid_reward` is true in `result.json` (failures Harbor still grades, such as `AgentTimeoutError` or `NonZeroAgentExitCodeError`), answering and receiving go on and the verifier reward counts; a retryable provider error can also carry a scored timeout when the same trial’s watchdog confirms that it stopped the agent PID. The verifier’s zero for a missing answer counts toward accuracy and, with strict intervention evidence, toward robustness. `benchmark.py task-budgets --dataset-version <version> --task <task>…` prints each task's declared answer and verifier budgets, which the platform uses to check a reliability evaluation's per-run limit. `strict` is true when every intervention was applied, the change reached the next model request, and the bridge never lost the hook service. A replacement result over 1,000 lines or 32 KiB is not applied: Agents cut long tool results before the model reads them (OpenCode 2.2.0 at 2,000 lines or 50 KiB), so the change could not reach the model as written. That call is recorded as `intervention.skipped` with the method, the measured lines and bytes, and the limit; it does not count as an intervention, which moves on to the next eligible call. The limit is one platform default for every Agent.

Trajectory completeness requires a parseable trajectory, a final reply, and an execution that the watchdog did not stop. For reliability runs in which the OpenCode CLI returns 1, output capture succeeds, and Harbor classifies the exit as a generic nonzero exit, `reliability/opencode-completion.json` can confirm that the same main session succeeded during Agent execution, finished with `stop`, and had no reported CLI error. The trajectory can then contribute to TRAJ_D and TRAJ_S. The original exit and Verifier reward remain in the run record.

**Platform fields**

- **Create**: `POST /api/experiments` accepts `reliability: { classes, conditions? }`. The `conditions` array names the selected subtypes, with at least one for each selected class. Omit it to use the class defaults. The platform validates the choices against the catalog and writes the frozen `runConfig.reliability`: `catalogVersion`, `classes`, `conditions` (subtype → class), repeats, and injection settings. Every task × condition × repeat is one ExperimentCase, recorded in `reliabilityCondition` and `reliabilityRepeat`.
- **Dispatch**: `agentConfig.reliability` carries the condition and `catalogVersion`.
- **Environment check**: the execution context carries `experiment.reliability.catalogVersion`, and the client must match it.
- **Receive**: evidence is stored in `BenchmarkCaseRun.reliabilityEvidenceJson`, and `summary.json` and `hooks.jsonl` are registered as `kind = reliability` evidence.
- **Query**: `GET /api/benchmark/v1/experiments/{id}` and the experiment detail API return the `reliability` metric summary with each row's condition and evidence, and accept `condition` and `class` filters. `GET /api/benchmark/reliability/catalog` returns the catalog.

**Agent output**: OpenCode submissions carry `submission/agent/opencode.txt` (OpenCode's full JSON output) and `submission/agent/opencode-server.log` (OpenCode's own log, copied out of the sandbox session's data directory after the run without changing OpenCode's exit code), both registered as `kind = agent` evidence. The client replaces values of environment variables whose names contain KEY, TOKEN, SECRET or PASSWORD with `[REDACTED]`. A file over 4 MiB keeps only its last complete lines, as `opencode.tail.txt` or `opencode-server.tail.log`. `receive` accepts only these four names. When OpenCode exits with a non-zero code, the error message starts with the type and message of the last `error` event it printed.

### Harbor Benchmark traces

For runs that use ATIF delivery, the Insight client redacts the Harbor `agent/trajectory.json` ATIF and converts it to OTLP Protobuf with the official `harbor-atif2otel` 0.1.1 library. This runs on the client host with `uv` and Python 3.12 or newer. Trace duration uses the Trial’s Agent execution interval and includes all timestamped steps. When the execution interval is unavailable, the duration covers the recorded steps. For xiaoO, the existing Insight Collector runs on Python 3.10 or newer in the task sandbox. The completion hook records input, output, and total tokens provided by xiaoO for each model call. The collector writes OTLP JSON to the Harbor agent log directory at session end. The client retrieves the file, binds its session to the case run, and redacts the payload. Both paths send the trace to the existing `POST /api/ingest/otel/v1/traces` endpoint using the experiment owner's `AGENT_INSIGHT_API_KEY` on the client. When an answer is rejected and leaves no submission, the client still uploads the trial's `agent/trajectory.json` ATIF. When the platform accepts a trace after the case has been finalized, it links the case to the execution on the accepted status, without replacing a link written at finalization. [Harbor plugin documentation](https://docs.harborframework.com/plugins/existing-plugins#atif-to-opentelemetry)

The converter searches the client PATH first and then the user’s `~/.local/bin` for uv.

OpenCode v2 uses the original user input as the task text. Trace details list each tool call under the model turn that issued it. Tool-only turns show the tool names. The Agent root is displayed separately.

The ATIF and xiaoO OTLP paths use `harbor:<runId>` as both its session key and the seed for stable trace and span IDs. The client stores pending data locally and retries transient delivery errors. After acceptance it reports the association through the existing execution progress endpoint. After ingestion, the client answer and scoring step in Case execution progress shows the Trace ID and opens the trace for that attempt. The list, detail view and copy action show the run ID without its internal prefix. Missing trace files, missing credentials and conversion failures have their own trace status. Rerunning a case creates a new answer and trace. Historical OpenCode traces already linked to a case remain available. The legacy upload and binding format has been retired.

### JiuwenSwarm in the task sandbox

The personal client discovers the installed `workswarm` version and probes its Linux virtual environment against the task image. A compatible environment is mounted read-only. Otherwise the executor reuses or builds a local Linux runtime for the selected version and architecture. Each session starts `jiuwenswarm-process` in the task workspace with a private writable copy of the client profile. Skills, extensions and MCP settings come from this profile. The model connection is supplied at execution time. The sandbox retains its task PATH. The personal CLI starts by absolute path, and configured local stdio MCP servers can still use commands from its virtual environment.

The observability extension exports native spans to a sandbox-local receiver, which saves `jiuwen-trace.otlp.json` in the execution logs. The Insight client redacts the payload, uploads it to the existing authenticated OTLP endpoint, and retries temporary failures. The Run links to the native trace ID confirmed by Insight.

### JiuwenSwarm Enterprise on Harbor

The experiment wizard shows enterprise targets as `Agent name · Organization · JiuwenSwarm Enterprise` and omits the organization when none is available. For duplicates, the label includes the instance name before the harness name and adds the last eight characters of the Agent ID if the labels still match. Benchmark experiment details display the Agent label. Dispatch uses the Agent ID.

Enterprise administrators install or upgrade the tool bridge and Rail with `python3 scripts/install-jiuwen-enterprise.py /path/to/enterprise-deployment` on the systemd host with access to the AgentServer shared volume. For a first installation supply the authorized `--agent-id` and the Worker-accessible private `--rail-url`. Upgrades reuse the existing bindings and credentials. Run during an idle window. The command checks the Gateway extension registry, each Worker's files and connectivity, and the bridge protocol version. Repeating it skips an unchanged installation. Executor users continue to use the existing curl installer.

Select `jiuwenswarm-enterprise` with a client configured for an authorized enterprise Agent and relay. Each Harbor Trial gets a new enterprise WebSocket session. The client checks that the routed AgentServer has the current Rail enabled. It then sends the task as the first chat message. Before the first model call, the Rail waits for the client to verify the binding with a sandbox-local challenge file and remove that file. The challenge travels through the relay.

The enterprise Rail offers the model only the bridged tools enabled for its Agent. These are `read_file`, `write_file`, `edit_file`, foreground `bash`, `grep`, and `glob`. Searches run inside the bound Trial sandbox and keep their original tool names in the Trace. Search requires Python 3. Content search uses ripgrep when available and otherwise uses GNU grep, which lacks the type and multiline options. File operations handle UTF-8 text, and `edit_file` requires Python 3 in the task image. Evaluation sessions stop when the relay is unavailable. Ordinary sessions use the native enterprise tools.

The client records each tool result before posting it to the relay. A retry with the same tool call ID reuses that result. An operation whose outcome is unknown stops the Trial without replaying the write. [Deployment configuration](../../../zh/how-to/evaluation/benchmarks/deploy-services.md#配置-jiuwenswarm-企业版-harbor-agent)

Install the Insight observability extension on the enterprise AgentServer to export native spans via OTLP. The Harbor client reports the enterprise session ID and the formal answer request ID. Insight uses its session index to locate the completed root span for that request and user. The case detail links to the answer trace. The binding check creates no chat turn.

The Case table shows overall, result and trajectory scores. The dataset evaluator contributes to the result score. Open its card for the verdict, native metrics and evidence. Supplemental evaluators contribute to their own category, and failed evaluations are excluded from averages. A Case retry creates a new Trial and invokes the Agent again. The individual result retry endpoint returns HTTP 409 for Benchmark experiments.

Task metadata may define metric display rules under `metadata.insight.metrics.<metric-key>`. Each definition requires `label` and supports `format` (`number`, `boolean`, `percentage`), `scale`, `precision`, and `unit`. Boolean display requires distinct `trueValue` and `falseValue`, with optional `trueLabel` and `falseLabel`. Import freezes definitions in the public Task reference. Raw values remain available in Case details, and display mappings do not change stored scores or aggregates. Reimport to apply changed definitions to a new snapshot.

Dispatch carries the Hub source or a validated local dataset identity in `benchmarkKey`. Local imports matching the complete official SWE-bench Verified ID list use the Verified mirrors. Existing local datasets are checked on dispatch. For a Verified subset, declare `metadata.insight.benchmarkKey = "swe-bench/swe-bench-verified"` in each Task and use official instance IDs. The client reads shared download settings and matching dataset rules from `executor.yaml`. Verifiers receive the package index through Harbor's `--ve` flags. SWE-bench Verified rules can resolve Docker base images through SWR during preparation and resolve commit-pinned GitHub Raw requests through GitCode during verification. The original Task snapshot and digest are preserved.

## Browsing submitted archives

Case details expand submitted ZIP archives into a file tree when the uncompressed total is at most 10 MiB and the archive contains at most 200 files. Larger archives remain available as ZIP downloads. Individual previews are limited to 1 MiB; nested archives are downloaded without recursive extraction. Harbor collection manifest entries appear as submitted files. Execution receipts, results, trajectories and the manifest appear under collapsed run records.

The existing authenticated artifact content endpoint accepts `view=entries` for the directory, `entry=<full member path>` for a member and `preview=1` for preview limits.

## Native Agent names in Harbor traces

Harbor traces preserve the harness-reported `gen_ai.agent.name`, `agent.name` or `witty.agent.name`. The root Agent determines the primary name; individual calls inherit the nearest reported name along their parent spans. Missing names use `unknown`. The framework remains Harbor, and integration identifiers such as `opencode-v2` do not replace native Agent names. Ordinary experiment naming is unchanged.

Run `npx tsx scripts/benchmark/repair-trace-agent-names.ts` with the intended `AGENT_INSIGHT_HOME` and absolute SQLite `DATABASE_URL` to repair historical traces from retained OTLP events. The command backs up the database before updating identity fields and session Agent names. It skips traces with missing source events or mismatched owners and preserves messages, metrics, trace IDs and experiment bindings.

Benchmark execution failures use the existing completion error code and message. The client extracts the failing stage and a public reason before workspace cleanup. A JiuwenSwarm personal Process CLI failure can include its runtime error code. An enterprise session rejection can identify an empty routing pool when the gateway reports it. Case details and execution progress use the same diagnostic.

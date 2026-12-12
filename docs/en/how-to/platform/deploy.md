# Deploy Agent Insight

## Built-in OpenCode

The source launcher installs and checks the pinned OpenCode v2 package with npm. The API image includes the binary for its target architecture. Neither requires a global installation or a separate OpenCode config file. Offline images need no OpenCode download. The API still needs network access to the model endpoint.

1. Sign in as the task owner. Save and activate a streaming model in Model Registry. Diagnosis tools also require tool calling.
2. Run an ordinary execute-then-score experiment with platform OpenCode and check the case output and score. Newly started tasks pick up the active model without a restart.
3. For device dispatch, install and configure the selected Agent on the device. The platform keeps registered model credentials on the server.

Each API process runs up to two platform OpenCode tasks at once by default. Further calls wait in order. Two replicas with default settings can run up to four tasks in total. On a resource-constrained host, set `AGENT_RUNTIME_MAX_CONCURRENCY=1` in the deployment `.env` file. Restart the source service or rerun the deployment command to recreate the API container. Device dispatch and direct model calls do not consume these slots.

The following workflows use the bundled runtime.

- Ordinary experiments, case retries, standalone evaluation jobs, batch execution and grayscale comparisons targeting platform OpenCode.
- Default Trace and case diagnosis, artifact diagnosis, and single or A/B execution in Debug Workbench.
- Skill snapshot execution, drafting optimizations from diagnosis, and behavioral retests that rerun the original and candidate Skills.

Scoring recorded Traces, connection tests and model-based scoring can use stored evidence or direct model calls. Device dispatch, Benchmark sandboxes and the optional remote interactive service use their own execution environments.

The platform starts without a model. Tasks that need one report a missing model. Replicas must share the transactional database and settings encryption key. To override the bundled runtime, set all three variables `EVALUATION_OPENCODE_BINARY` (absolute executable path), `EVALUATION_OPENCODE_CONFIG` (absolute configuration path) and `EVALUATION_OPENCODE_MODEL` (model ID).

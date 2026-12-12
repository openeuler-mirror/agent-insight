# Deploy Agent Insight

## Image installation

### Build platform images

The build host needs Docker Buildx and access to base images and npm, Debian and Python packages. Check supported architectures with `docker buildx inspect --bootstrap`. Choose one command.

```sh
bash scripts/build-images.sh amd64  # Linux x86-64
bash scripts/build-images.sh arm64  # Linux ARM64
bash scripts/build-images.sh all    # Build both architectures in sequence
```

The script loads both images locally, verifies their architecture and prints size, duration and a startup command. Tags use `<version>-<architecture>`. The default version is a short Git revision with `-dirty` for tracked changes, or `local` without Git metadata. Use a clean checkout and pin `--version` for releases.

Web includes the Next.js standalone output, static assets and the Node.js runtime for dynamic pages, redirects and proxying `/install` and `/v1`. API includes server code, production dependencies, built-in Skills, the Harbor runtime and prebuilt client installers. BuildKit manages the build cache.

By default each architecture gets one `.tar.gz` archive containing API and Web. The script writes `MD5SUMS` in `dist/images-<version>-<architecture or all>-<UTC timestamp>/`. Set `--output` to select a new directory or use `--load-only` to skip export. The build host needs gzip and either md5sum or md5. Pass the compressed file directly to `docker load -i`.

### Offline deployment

Use a new output directory on the build host. Transfer the entire output directory together with `scripts/`, `deploy/` and `.env.example` from the same release. Preserve their relative paths. Separately preload `clickhouse/clickhouse-server:26.8` for the target architecture or configure external ClickHouse.

```sh
# Build host
bash scripts/build-images.sh all --version v1 --output dist/images-v1

# Target host, amd64 example. Stop on checksum failure.
(cd dist/images-v1 && md5sum -c MD5SUMS) &&
docker load -i dist/images-v1/agent-insight-v1-amd64.tar.gz &&
AGENT_INSIGHT_API_IMAGE=agent-insight-api:v1-amd64 \
AGENT_INSIGHT_WEB_IMAGE=agent-insight-web:v1-amd64 \
  bash scripts/start-image.sh
```

These image overrides apply to this invocation. Save both tags in the selected environment file to reuse them on restart.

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

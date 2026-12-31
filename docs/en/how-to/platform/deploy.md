# Deploy Agent Insight

[中文](../../../zh/how-to/platform/deploy.md) · [Configuration](../../reference/platform/configuration.md) · [Upgrade and rollback](upgrade-and-rollback.md) · [Backup and restore](backup-and-restore.md)

A single host uses **SQLite** for transactions by default. **ClickHouse is required** for Traces, Spans and analytics. Both deployment methods start Web and API. Run the commands from the repository root. For an existing deployment, see [Upgrade and rollback](upgrade-and-rollback.md) first.

| Environment | Choose | Requirements |
| --- | --- | --- |
| Docker, online, no database | [Images](#image-installation) | Docker Engine, Compose v2 and matching API and Web images. The script can start bundled ClickHouse |
| Offline host without Compose | [Standalone bundle](#build-a-standalone-offline-bundle-in-gitcode) | Linux and Docker Engine. Includes PostgreSQL and ClickHouse by default |
| Offline server | [Offline deployment](#offline-deployment) | Matching platform images, release scripts and configuration, plus a ClickHouse image or accessible service |
| Build from source | [Source](#source-installation) | Node.js, npm, Bash, Python 3.11+, accessible ClickHouse and the prerequisites below |
| Existing databases | [Database selection](#database-selection) | Both methods support external databases. Configure connections before startup |

**Docker requirements for experiments**

- **Server** — Ordinary experiments, grading recorded traces or Skill experiments, and additional Benchmark evaluators require a running Docker daemon. Give the API access to Docker and [prepare the verifier image](#prepare-the-verifier-image). This also applies to source deployments. Benchmarks that use only official scoring can skip the server verifier image.
- **Execution device** — Install and start Docker on the device running a [Harbor Benchmark](harbor-benchmark.md). Devices that only collect traces or generate answers locally for ordinary experiments do not need Docker.

## Deployment directory and environment file

The first argument selects the deployment directory, defaulting to the current directory. Both scripts read `.env` in that directory. If missing, the script uses [.env.example](../../../../.env.example) to generate settings, the initial admin password, a bootstrap token and an encryption key. Keep existing files intact. Changes to `.env.example` do not update an existing `.env`.

The startup scripts configure [Harbor Benchmark](harbor-benchmark.md) automatically. On installation or upgrade, they generate a separate signing key in the deployment `.env` if `EVALUATION_BENCHMARK_SIGNING_KEY` is missing or empty. Restarts reuse the key. Back up this file with the datasets. Configure replicas to share the same key and dataset store before starting them.

To set image tags, ports or databases before startup, generate the file first. Choose one command.

```sh
bash scripts/prepare-deployment-env.sh .env image
# Or for a source deployment
bash scripts/prepare-deployment-env.sh .env source
```

Alternatively set `AGENT_INSIGHT_ENV_FILE` in the shell. Relative paths start at the deployment directory. These commands use `/opt/insight/config/source.env` and `/etc/insight/platform.env` respectively. Later examples use the defaults. Substitute your own directory and path.

```sh
AGENT_INSIGHT_ENV_FILE=config/source.env bash scripts/start-source.sh /opt/insight
AGENT_INSIGHT_ENV_FILE=/etc/insight/platform.env bash scripts/start-image.sh /opt/insight
```

- Source uses Node’s `--env-file`. Exported shell variables take precedence. Relative data and log paths start at the deployment directory.
- Compose uses `--env-file` for image names, port mappings and other substitutions. It also passes `env_file` to the migration and API containers. Explicit container settings take precedence. Host variables only reach containers when passed through.

## Address and ports

Web listens on port 4311 on all IPv4 interfaces by default. Set `WEB_HOST=127.0.0.1` for local access only. For `http://192.0.2.40:3000`, change the Web port in the selected file.

```dotenv
WEB_HOST=0.0.0.0
WEB_PORT=3000
PLATFORM_PUBLIC_URL=
```

Leave `PLATFORM_PUBLIC_URL` blank for direct HTTP access by IP. Restrict access to unencrypted HTTP. For DNS names, HTTPS or a reverse proxy, set the browser-facing origin and forward device WebSockets. See [Network and public address](../../reference/platform/configuration.md#network-and-public-address).

## Database selection

- **SQLite** suits one host. Leave external transactional URLs and MariaDB fields blank. Import the old `master` database `witty_insight.db` separately. Its schema differs from `platform.sqlite3`.
- **PostgreSQL, openGauss or MariaDB** require a provisioned database and migration privileges. Set just one of `POSTGRESQL_URL`, `OPENGAUSS_URL` or `MARIADB_URL`. For MariaDB you can also leave the URL blank and inject the host, port, database, username and raw password separately into the API and migration job. Changing a URL does not move data. See [Examples and MariaDB requirements](../../reference/platform/configuration.md#databases).
- **Existing ClickHouse** requires `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER` and `CLICKHOUSE_PASSWORD` as applicable. For images, use an address reachable from the container. An external database connection failure stops initialization.

For a legacy import with `tools/data-migration/direct_witty.py`, `--sample 1` writes real data. It checks names and renamed accounts against the full source directory and processes only the selected owners. Use `--verify-report /path/to/apply.jsonl` with the same snapshot to recheck the identities of created and reused accounts. Missing accounts and changed identities fail verification. Trace verification reads 100 spans per page and checks content, attributes, timing and parent links. For older reports the tool rebuilds missing span digests from the snapshot.

### Upgrading a database that ran a Harbor preview

Stop all old API instances and writers. Back up the transactional database, ClickHouse and artifact directory, then rehearse on a copy. Run migrations from a single deployment process. For source deployments run `npm run observation:migrate`. For container deployments use the migration entry point shipped with the release.

The canonical order is `073-account-session-deadlines.sql`, `074-device-result-saved.sql`, then `075-experiment-trace-links.sql`. A database with the released 073 receives the remaining two migrations. A preview database may have applied the device result migration immediately after 072, optionally followed by the Trace migration. The migrator checks the full history of filenames and checksums. On an exact match it adds the missing session columns and renumbers the preview records without replaying their SQL or overwriting saved results and Trace links.

Verify these three entries in `agent_insight_schema_migrations`, start the new API and check that `/ready` returns 200 before restoring traffic. If history validation fails, keep the backup and check versions and checksums. Do not delete history entries or bypass validation. Restore the pre-upgrade backup before rolling back to the old service.

## Select artifact storage

The default is the filesystem. For a new deployment, configure the same [S3-compatible storage](../../reference/platform/configuration.md#artifact-storage) for every API replica and migration job. For example, set the following in the deployment environment file for MinIO and inject `OBS_ACCESS_KEY` and `OBS_SECRET_KEY` through a secret manager.

```dotenv
STORAGE_ARTIFACT_ADAPTER=s3
OBS_URL=https://storage.example.com:9000
OBS_BUCKET=agent-insight
```

Use a dedicated private bucket. Allow bucket checks, object reads, writes, deletes and multipart uploads. A missing bucket also requires creation permission. Each storage instance checks the bucket on its first write. Concurrent writers share that check. After it succeeds, subsequent writes upload directly. If the check fails or an upload returns `NoSuchBucket`, the write fails and the next write checks the bucket again.

Each upload stages the entire artifact in the system temporary directory. Reserve space for concurrent uploads. Write a test artifact and read it from another replica to verify access and content. The readiness probe does not check object storage connectivity.

Concurrent multipart uploads of the same artifact use independent upload IDs. Grant `s3:AbortMultipartUpload` to allow each writer to clean up its own failed upload. Configure a bucket lifecycle rule to remove incomplete uploads left behind by process crashes.

For legacy imports, `online_witty.py` reads artifact settings from the selected API container. With S3, it keeps the account ledger on the container's shared `/data` volume so retries can identify previously imported accounts. Use `--show-target` to check the S3 endpoint and bucket. Confirm the target again after changing either. Direct imports with `direct_witty.py` default to the filesystem. For an S3 target, set `STORAGE_ARTIFACT_ADAPTER=s3` and the same `OBS_*` variables in the script's environment. Both migration reports record the S3 endpoint and bucket and exclude credentials.

Changing adapters leaves existing artifacts in place and reads only from the selected backend. For an existing deployment, keep the original settings until you have stopped writers, backed up the data, copied all objects and verified them. Synchronize new artifacts before rolling back. Keep the platform volume for local files such as SQLite and Harbor data. The client installer directory is independent.

## Image installation

Install local Docker Engine and Compose v2. Set `AGENT_INSIGHT_API_IMAGE` and `AGENT_INSIGHT_WEB_IMAGE` to matching images. The defaults are `agent-insight-api:local` and `agent-insight-web:local`. For server grading, [prepare the verifier image](#prepare-the-verifier-image).

The startup script detects the local Unix socket group and checks that the API sees the deployment daemon. **The API has Docker administration privileges** even with a read-only socket mount. Use a trusted API image. Each case runs in a temporary container without network or socket access. See [server-side grading](harbor-benchmark.md).

```sh
bash scripts/start-image.sh
```

With `CLICKHOUSE_URL` blank, the script enables bundled ClickHouse. Compose attempts to pull missing images. The generated image configuration includes a database user and random password. For an existing file, fill in `CLICKHOUSE_USER` and `CLICKHOUSE_PASSWORD`. Once the database is ready, Compose runs migrations and starts API and Web. SQLite and artifacts use `platform-data`. Bundled ClickHouse uses `clickhouse-data`.

### Prepare the verifier image

For both source and image deployments, prepare the image on the Docker daemon that the API uses. The API starts grading containers on demand. No separate grading service is required.

| Deployment | What to prepare |
| --- | --- |
| Online (default) | When `EVALUATION_HARBOR_VERIFIER_IMAGE` is unset or blank, the API reads `repository` from its bundled [verifier-image.json](../../../../extensions/evaluation/benchmarks/harbor/verifier-image.json). It currently points to `swr.cn-east-3.myhuaweicloud.com/agent-insight-2/agent-insight-verifier` on Huawei Cloud SWR |
| Local build or import | Set `EVALUATION_HARBOR_VERIFIER_IMAGE` to the full local tag, such as `agent-insight-verifier:v1.0.0-amd64`. [Build just the verifier](harbor-benchmark.md#server-grading-for-ordinary-experiments) or load the archive from `build-images.sh` |
| Docker Hub or another registry | Confirm that the repository has the required version and architecture. Set the namespaced repository in the deployment directory’s `.env` |
| Standalone GitCode offline bundle | Select the Harbor verifier when packaging. Installation imports the UBI9 image and enforces `never`. No registry configuration is needed |

The following defaults apply without manual configuration. To override the repository, set the first variable in the deployment directory’s `.env` to a path such as `registry.example.com:5000/team/agent-insight-verifier`. Environment variables set on the startup command take precedence over `.env`.

```dotenv
EVALUATION_HARBOR_VERIFIER_IMAGE=
EVALUATION_HARBOR_VERIFIER_PULL_POLICY=missing
```

For the default repository or a custom repository without a tag or digest, the API builds the tag at startup from the last entry in its [verifier release manifest](../../../../extensions/evaluation/benchmarks/harbor/verifier-runtime.json) and the API process architecture. For example, with version `v1.0.0`, the tag is `v1.0.0-amd64` on x86-64 and `v1.0.0-arm64` on ARM64. Keep the same configuration across API upgrades and rollbacks.

To use a custom tag or pin a specific image, include `:tag` or `@sha256:digest`. The API preserves explicit references, including `:latest`. Rerun the startup script after changing the configuration.

The API runs `docker image inspect` on the resolved reference first and reuses a local match. It runs `docker pull --quiet` only when the resolved reference contains `/`, the policy is `missing` and the image is absent. To disable verifier downloads, specify a local name without `/` or set the pull policy to `never`.

Background download failures are logged without blocking startup. Before dispatch, experiments requiring grading retry under the same policy and run a self-test. If the pull fails, check the reference, registry access and network. For a private registry, an authenticated operator can run `docker pull <full-reference>` on the same daemon, verify with `docker image inspect <full-reference>` and retry the experiment. For self-test failures, check the architecture, read-only mounts and seccomp support.

### Build platform images

The build host needs Docker Buildx and access to base images and npm, Debian and Python packages. Check supported architectures with `docker buildx inspect --bootstrap`. Choose one command.

```sh
bash scripts/build-images.sh amd64  # Linux x86-64
bash scripts/build-images.sh arm64  # Linux ARM64
bash scripts/build-images.sh all    # Build both architectures in sequence
```

The script loads all three images locally, verifies their architecture and prints size, duration and a startup command. Python 3 checks the independent verifier release before building. Verifier tags use `<runtime-version>-<architecture>`. The `--version` option sets the API, Web and archive versions only. Their default version is a short Git revision with `-dirty` for tracked changes, or `local` without Git metadata. Use a clean checkout and pin `--version` for releases.

Web includes the Next.js standalone output, static assets and the Node.js runtime for dynamic pages, redirects and proxying `/install` and `/v1`. API includes server code, production dependencies, built-in Skills, the Harbor runtime and prebuilt client installers. BuildKit manages the build cache.

When deploying Web separately, set `AGENT_INSIGHT_API_URL` in the **Web container's runtime environment**, for example `http://api:4310`. Web reads it on each request to proxy `/install`, `/v1` and `/v1/*` and to check sessions. Use an HTTP(S) base URL with an optional path prefix. Credentials, query strings or fragments cause requests to fail. Restart Web with the new address to reuse the same image. Keep `PLATFORM_PUBLIC_URL` set to the public address users visit.

An unset or blank value defaults to `http://127.0.0.1:4310`. The bundled Compose and offline deployments share the API network and use this default. The source launcher derives the address from `API_HOST` and `API_PORT`.

By default each architecture gets one `.tar.gz` archive containing API, Web and the verifier. The script writes `MD5SUMS` in `dist/images-<version>-<architecture or all>-<UTC timestamp>/`. Set `--output` to select a new directory or use `--load-only` to skip export. The build host needs gzip and either md5sum or md5. Pass the compressed file directly to `docker load -i`.

### Publish the verifier image

For maintainers only. Both `build-images.sh` and the GitCode offline workflow leave registry publication to the maintainer. To offer downloads, sign in to the target registry on the build host and replace the placeholder below. Run once per architecture (`amd64` and `arm64`) after building and testing the local image and checking that the tag is unpublished.

```sh
arch=amd64
repo=docker.io/your-team/agent-insight-verifier
version=$(python3 -IB deploy/images/verifier_version.py) &&
docker tag "agent-insight-verifier:$version-$arch" "$repo:$version-$arch" &&
docker push "$repo:$version-$arch"
```

Record the reported digest, verify the architecture and test a pull from the deployment host. Keep published tags immutable. When the base image, OpenCode or another runtime dependency changes, append a release following the [version rules](../../../../AGENTS.md#评测沙箱镜像版本管理). For grading code changes alone, update the API.

### Build a standalone offline bundle in GitCode

The target Linux host needs Docker Engine and can run without Compose or Internet access. The builder needs network access. Merge the [workflow YAML](../../../../.atomgit/workflows/package-offline.yml) and packaging scripts together into the default branch `master` to register the [manual workflow](https://docs.gitcode.com/docs/help/home/org_project/pipeline/running-pipelines/manually-trigger-pipeline/).

1. Open **Actions → Agent Insight 离线镜像 → Run** and select `master`. When the job starts, it checks out the latest commit on the current repository's `master` branch. Check the exact revision in the log or the artifact's `source-commit`. Builds are manual and queued one at a time.
2. Select `amd64` for x86_64 or `arm64` for aarch64. PostgreSQL, ClickHouse and the Harbor verifier are checked by default. Uncheck PostgreSQL before selecting MariaDB or openGauss. Multiple transactional databases are rejected before downloads. The plan-only checkbox validates inputs and trigger permissions without producing artifacts.
3. Download the ZIP from the completed run's artifacts. Retention is set to seven days. Check repository download permissions and save a copy before expiration. Keep credentials and customer files out of artifacts.
4. Extract the ZIP and transfer its contents into an empty directory on the target. Follow `INSTALL.txt`. This procedure supports one standalone installation per host. Back up the corresponding `.env` and data volumes together.

Web and API are always included. Other images depend on the checkboxes.

- The default bundle has five images. Unchecking only the Harbor verifier gives four. The platform starts without sandbox grading.
- Without a transactional database, the API uses SQLite on its volume. Without bundled ClickHouse, configure external ClickHouse before installation. Clearing all image checkboxes leaves only Web and API.
- Run `WITH_VERIFIER=false bash scripts/package-offline.sh amd64 --plan` to preview a bundle without grading. Its archive name ends in `-no-verifier.tar`.

```bash
sha256sum -c SHA256SUMS && md5sum -c MD5SUMS
# Continue only if both checks pass, in a directory containing this bundle only.
tar -xf agent-insight-*.tar
cd agent-insight-*/
bash deploy.sh init
# Edit .env as needed before starting the services.
bash deploy.sh install
bash deploy.sh status
```

**When grading is selected**, both architectures include `agent-insight-verifier:<runtime-version>-ubi9-<architecture>`. It shares Node.js and Python 3.12 layers with the API. Grading starts a temporary container per case. Offline bundles never pull the verifier. Installation verifies image digests. Run `bash deploy.sh check` for an offline scoring test.

With grading enabled, installation loads all images into the same Docker daemon. Startup checks API access to Docker. Run `bash deploy.sh check` to verify resource limits and seccomp support, or let the first grading preflight perform those checks. Only the API receives the socket and control of the daemon. Use `bash deploy.sh restart` to recreate existing containers with the new mount.

**Without the verifier**, installation and startup skip grading checks. The API receives no Docker socket. Grading never falls back to the host.

The installer saves the first available Web port from 4311 through 4330. An explicit `WEB_PORT` must be free. API and database ports are unpublished by default. Optional mappings are `API_PUBLISH_PORT`, `POSTGRES_PUBLISH_PORT` (use `TRANSACTIONAL_PUBLISH_PORT` for other transactional databases), `CLICKHOUSE_HTTP_PUBLISH_PORT` and `CLICKHOUSE_TCP_PUBLISH_PORT`. These bind to loopback by default. Without a bundled ClickHouse, set a container-accessible `CLICKHOUSE_URL`, database name and credentials before installation. Use `bash deploy.sh restart` after port changes. The separate custom evaluator script runner is outside this bundle.

**Maintaining dependencies**  The openEuler x86 and GitCode hosted ARM runners need Git, Bash, GNU tar, ar, curl, xz, gzip and Python 3.8+. No Docker daemon is required. Builds use Node.js, npm and Python package sources. When grading is selected, the builder also downloads the Docker CLI and libseccomp from download.docker.com and deb.debian.org with SHA-256 checks pinned per architecture. Offline bundles use the separate `offline-runtime` stage in the Dockerfile. Regular builds still use the `runtime` stage. The public Shanghai SWR snapshot contains UBI9, Harbor, Python, PostgreSQL and ClickHouse. Missing optional MariaDB and openGauss layers are downloaded by pinned platform digest from `mirror.gcr.io` when selected. Download or checksum failures stop the build.

To refresh dependencies or reduce reliance on external mirrors, use the [snapshot tool](../../../../tools/prepare_offline_deps.py) on a trusted online host with Docker Buildx and native or emulated support for the target architecture. Run the command for each required architecture from the repository root.

```bash
python3 tools/prepare_offline_deps.py amd64 --extra
python3 tools/prepare_offline_deps.py arm64 --extra
```

The optional `--extra` flag includes MariaDB and openGauss. The script creates a local snapshot only. Inspect it for third-party content only, push it to `swr.cn-east-3.myhuaweicloud.com/agent-insight-2/agent-insight-build-deps`, verify anonymous access and update the per-architecture manifest digests in [BUNDLES](../../../../deploy/images/offline_images.py). Regular builds require no SWR credentials. When the Dockerfile or .dockerignore changes, review runtime, file selection and entry points before updating the packaging script and SHA-256 checks. Test both architectures again.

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
EVALUATION_HARBOR_VERIFIER_IMAGE=agent-insight-verifier:v1.0.0-amd64 \
  bash scripts/start-image.sh
```

These image overrides apply to this invocation. Save all three tags in the selected environment file to reuse them on restart.

## Source installation

Provide Node.js 22.13 or later, npm, Bash, Python 3.11 or later and a reachable ClickHouse service. The script does not install ClickHouse. A blank URL uses `http://127.0.0.1:8123`. See the [ClickHouse installation guide](https://clickhouse.com/docs/install). Building all client installers also requires pip.

```sh
bash scripts/start-source.sh
```

Source startup checks the server Harbor grading API and dataset export command. It reuses a compatible installation or installs Harbor using uv or Python 3.12 with venv and pip. Startup stops if setup fails. The managed version matches the API image (0.27.0) and is cached under `platform-runtime/` in the deployment data directory. For offline use, preinstall a compatible environment and point `EVALUATION_HARBOR_PYTHON` and `EVALUATION_HARBOR_CLI` to its executables. Invalid overrides stop startup.

Source startup skips image builds. For server grading, give the API account access to the deployment daemon through the Docker CLI and [prepare the verifier image](#prepare-the-verifier-image) locally or through a registry.

The script then installs platform and Web dependencies, builds client installers and Web, runs migrations, waits for the API’s `/ready` check and starts Web in the foreground.

Complete installers are cached in `data/client-installers/<Git revision>/`. A new revision rebuilds them. Local installer source changes or missing Git metadata trigger a rebuild on each start. AutoGen builds require pip access to dependencies. Building the [Linux Harbor bundles](harbor-benchmark.md) requires GitHub releases and files.pythonhosted.org or a populated cache of the locked dependencies. For offline use, point `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` to prebuilt installers for this release, refresh them on upgrade and prepare npm and other build dependencies separately.

## Sign in and verify

Local, organization and IDaaS sessions expire after 8 hours without user input or 7 days from sign-in, whichever comes first. Clicks, keystrokes and scrolling can extend the session. Polling and switching tabs do not. When the session expires, the workspace opens the sign-in page and returns to the original link after sign-in. Unsaved form entries are lost.

For source and image deployments, set `PLATFORM_SESSION_IDLE_SECONDS` (default `28800`) and `PLATFORM_SESSION_MAX_SECONDS` (default `604800`) in the selected environment file. Both take whole seconds from 1 to 31536000. The idle limit cannot exceed the maximum. The API checks both values at startup and rejects invalid settings. Use the same values on all instances. Run the usual database migration on upgrade. Existing sessions retain their original expiry. New sessions support renewal. The 10-minute password setup window and project tokens are unaffected.

1. Open `http://SERVER-IP:4311` or your configured public address. Use `admin` and the initial `PLATFORM_LOCAL_ACCOUNT_PASSWORD` from the selected file for the first login.
2. Open Traces and Client Installation. Before copying a command for a remote device, check that the address is reachable from that device.
3. For source, inspect `logs/server.log` and `logs/web.log`. For images, this example reads logs using the default environment file at the repository root.

```sh
AGENT_INSIGHT_ENV_FILE="$PWD/.env" docker compose --project-directory "$PWD" --env-file .env -f deploy/compose/platform.yaml logs api web
```

## Run custom evaluator Skill scripts

When switching to the runtime-only verifier image, upgrade the API first or upgrade both together. Older APIs expect the grading files in the image. The new API provides the verifier and script guard through a read-only mount at `/app`. For grading logic changes, update and restart the API. When runtime dependencies change, confirm the repository has the matching release and update any explicit tag or digest.

On first use or after the local image ID changes, the API checks code injection, OpenCode, the script guard and a sample score. Custom evaluators use OpenCode in the [verifier image](#prepare-the-verifier-image) to call registered models through the API and run pinned Skill scripts in a container without external network access. The verifier handles scripts directly. It requires no separate script runner or device-side grading tools. Model credentials stay with the API. New grading traces include model and tool details. Existing traces remain unchanged.

## Client installation

Open Client Installation, select a framework such as OpenCode and run the supplied `curl` command on the Agent host. The installer detects the OS. OpenCode saves the platform address and personal reporting key in `~/.agent-insight/.env`.

To upgrade, rerun the installer for the selected framework. It updates managed plugins and reporting settings, replacing or backing up conflicting components. Preserve custom settings and other accounts’ queues. Reload or restart running frameworks once their tasks finish.

Standard Agents allow multiple selections. LangChain / LangGraph, LlamaIndex and AutoGen each open their own instructions and clear other selections. Click again to collapse. Follow the displayed OTLP, application registration or Python SDK steps.

On Linux and macOS, standard installs include the collector and resident client by default. The script requests a registration token and reports collector, service and RAS queue failures individually. OpenCode uses the local executable and settings. Linux prefers the user’s systemd manager. If the probe finds no usable manager it starts a detached process. See [container recovery](client-install.md#5-containers-and-persistent-volumes). macOS uses a LaunchAgent. Reinstalling under the same account reuses the device identity. The installer waits for a WebSocket acknowledgment before reporting the device online.

Both methods serve `/install` and the same client packages. Custom installer directories selected with `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` must include the resident client. The host needs Node.js 20.3 or later. Registration uses HTTP or HTTPS and the device connects via `ws://` or `wss://`. Forward WebSocket traffic through any proxy.

Username-only installation defaults to off. Only on trusted private networks, set `PLATFORM_USERNAME_INSTALL_ENABLED=true` with `PLATFORM_LOCAL_ACCOUNT=1` and restart through the deployment script. Anyone who can reach this endpoint can obtain a personal collection key by username. See [Client installation (Chinese)](../../../zh/how-to/platform/client-install.md).

## Custom Benchmark datasets

Source startup prepares Harbor Python and creates `harbor/` under `PLATFORM_DATA_DIRECTORY`. The API image includes Harbor and stores datasets in the persistent volume at `/data/harbor`. To override the path, set `EVALUATION_HARBOR_STORE` in `.env`. Online deployments import SWE-bench Verified in the background by default. Standalone offline bundles skip dataset downloads by default.

Copy the [example manifest](../../../../deploy/config-examples/benchmark-datasets.example.yaml) to `config/benchmark-datasets.yaml` in the deployment directory. Both methods use the same format. See [Harbor import settings (Chinese)](../../../zh/how-to/platform/harbor-benchmark.md#自动导入评测集).

## Built-in OpenCode

The source launcher installs and checks the pinned OpenCode v2 package with npm. The API image includes the binary for its target architecture. Neither requires a global installation or a separate OpenCode config file. Offline images need no OpenCode download. The API still needs network access to the model endpoint.

1. Sign in as the task owner. Save and activate a streaming model in Model Registry. Diagnosis tools also require tool calling.
2. Run an ordinary execute-then-score experiment with platform OpenCode and check the case output and score. Newly started tasks pick up the active model without a restart.
3. For device dispatch, install and configure the selected Agent on the device. The platform keeps registered model credentials on the server.

Each API process runs up to two platform OpenCode tasks at once by default. Further calls wait in order. Two replicas with default settings can run up to four tasks in total. On a resource-constrained host, set `AGENT_RUNTIME_MAX_CONCURRENCY=1` in the deployment `.env` file. Restart the source service or rerun the deployment command to recreate the API container. Device dispatch and direct model calls do not consume these slots.

The following workflows use the bundled runtime.

- Ordinary experiments, case retries, standalone evaluation jobs, batch execution and grayscale comparisons targeting platform OpenCode.
- Default Trace and case diagnosis, artifact diagnosis, and single or A/B execution in Debug Workbench.
- Skill snapshot tasks targeting the platform runtime.

Experiments targeting an online device run on that device’s Agent. You can diagnose recorded Traces and generate a candidate. When the platform cannot dispatch the task, download the ZIP and verify the candidate in your own environment. See [Skill optimization](../optimization/skills.md).

Scoring recorded traces reuses existing answers and still requires the [verifier image](#prepare-the-verifier-image). Connection tests call the model directly. Device dispatch, Benchmark sandboxes and the optional remote interactive service use their own execution environments.

The platform starts without a model. Tasks that need one report a missing model. Replicas must share the transactional database and settings encryption key. See the [configuration reference](../../reference/platform/configuration.md).

## Custom model services

Source loads built-in Skills from `extensions/<module>/skills/`. The API image includes the same resources. In Model Registry enter the HTTP or HTTPS address reachable by the API, protocol and model name. Test and save. Back up `PLATFORM_SETTINGS_ENCRYPTION_KEY` and use the same key across replicas.

The platform does not infer reasoning effort from the model name or add gateway-specific parameters. The connection test timeout applies to health checks. Diagnosis uses the task budget. `MODEL_COMPLETION_TIMEOUT`, `MODEL_COMPLETION_TRUNCATED` and `MODEL_UPSTREAM_HTTP_ERROR` indicate generation timeout, truncated output and upstream HTTP rejection. Search logs by error ID or request ID.

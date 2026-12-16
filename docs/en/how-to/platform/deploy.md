# Deploy Agent Insight

[中文](../../../zh/how-to/platform/deploy.md) · [Configuration](../../reference/platform/configuration.md) · [Upgrade and rollback](upgrade-and-rollback.md) · [Backup and restore](backup-and-restore.md)

A single host uses **SQLite** for transactions by default. **ClickHouse is required** for Traces, Spans and analytics. Both deployment methods start Web and API. Run the commands from the repository root. For an existing deployment, see [Upgrade and rollback](upgrade-and-rollback.md) first.

| Environment | Choose | Requirements |
| --- | --- | --- |
| Docker, online, no database | [Images](#image-installation) | Docker Engine, Compose v2 and matching API and Web images. The script can start bundled ClickHouse |
| OpenShift | [Deploy to OpenShift](#deploy-to-openshift) | An existing project, image registry, default storage class and Route |
| Offline host without Compose | [Standalone bundle](#build-a-standalone-offline-bundle-in-gitcode) | Linux and Docker Engine. Includes PostgreSQL and ClickHouse by default |
| Offline server | [Offline deployment](#offline-deployment) | Matching platform images, release scripts and configuration, plus a ClickHouse image or accessible service |
| Build from source | [Source](#source-installation) | Node.js, npm, Bash, accessible ClickHouse and installer build dependencies |
| Existing databases | [Database selection](#database-selection) | Both methods support external databases. Configure connections before startup |

## Deployment directory and environment file

These settings apply to source and Docker Compose deployments. OpenShift uses a Secret in the project.

The first argument selects the deployment directory, defaulting to the current directory. Both scripts read `.env` in that directory. If missing, the script uses [.env.example](../../../../.env.example) to generate settings, the initial admin password, a bootstrap token and an encryption key. Keep existing files intact.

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

- **SQLite** suits one host. Leave external transactional URLs blank. Import the old `master` database `witty_insight.db` separately. Its schema differs from `platform.sqlite3`.
- **PostgreSQL, openGauss or MariaDB** require a provisioned database and migration privileges. Set just one of `POSTGRESQL_URL`, `OPENGAUSS_URL` or `MARIADB_URL`. Changing a URL does not move data. See [Examples and MariaDB requirements](../../reference/platform/configuration.md#databases).
- **Existing ClickHouse** requires `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER` and `CLICKHOUSE_PASSWORD` as applicable. For images, use an address reachable from the container. An external database connection failure stops initialization.

For a legacy import with `tools/data-migration/direct_witty.py`, `--sample 1` writes real data. It checks names and renamed accounts against the full source directory and processes only the selected owners. Use `--verify-report /path/to/apply.jsonl` with the same snapshot to recheck the identities of created and reused accounts. Missing accounts and changed identities fail verification. Trace verification reads 100 spans per page and checks content, attributes, timing and parent links. For older reports the tool rebuilds missing span digests from the snapshot.

## Image installation

Install Docker Engine and Compose v2. Set `AGENT_INSIGHT_API_IMAGE` and `AGENT_INSIGHT_WEB_IMAGE` to matching images. Defaults are `agent-insight-api:local` and `agent-insight-web:local`. If necessary, [build the images](#build-platform-images) first.

```sh
bash scripts/start-image.sh
```

With `CLICKHOUSE_URL` blank, the script enables bundled ClickHouse. Compose attempts to pull missing images. The generated image configuration includes a database user and random password. For an existing file, fill in `CLICKHOUSE_USER` and `CLICKHOUSE_PASSWORD`. Once the database is ready, Compose runs migrations and starts API and Web. SQLite and artifacts use `platform-data`. Bundled ClickHouse uses `clickhouse-data`.

### Build platform images

Docker and OpenShift share the same UBI9 Node.js 22 API and Web runtime images. Docker defaults to UID 1000 and GID 0. OpenShift can assign a nonzero UID. ClickHouse uses a separate upstream image. Set `CLICKHOUSE_IMAGE` to use an internal mirror.

The build host needs Docker Buildx, access to Docker Hub, GHCR and `registry.access.redhat.com`, and downloads of UBI RPMs, npm, Debian and Python packages. Build tools still use Debian. Check supported architectures with `docker buildx inspect --bootstrap`. Choose one command.

```sh
bash scripts/build-images.sh amd64  # Linux x86-64
bash scripts/build-images.sh arm64  # Linux ARM64
bash scripts/build-images.sh all    # Build both architectures in sequence
```

The script loads both images locally, verifies their architecture and prints size, duration and a startup command. Tags use `<version>-<architecture>`. The default version is a short Git revision with `-dirty` for tracked changes, or `local` without Git metadata. Use a clean checkout and pin `--version` for releases.

Web includes the Next.js standalone output, static assets and the Node.js runtime for dynamic pages, redirects and proxying `/install` and `/v1`. API includes server code, production dependencies, built-in Skills, the Harbor runtime and prebuilt client installers. BuildKit manages the build cache.

By default each architecture gets one `.tar.gz` archive containing API and Web. The script writes `MD5SUMS` in `dist/images-<version>-<architecture or all>-<UTC timestamp>/`. Set `--output` to select a new directory or use `--load-only` to skip export. The build host needs gzip and either md5sum or md5. Pass the compressed file directly to `docker load -i`.

### Build a standalone offline bundle in GitCode

The target Linux host needs Docker Engine and can run without Compose or Internet access. The builder needs network access. Merge the [workflow YAML](../../../../.atomgit/workflows/package-offline.yml) and packaging scripts together into the default branch `master` to register the [manual workflow](https://docs.gitcode.com/docs/help/home/org_project/pipeline/running-pipelines/manually-trigger-pipeline/).

1. Open **Actions → Agent Insight 离线镜像 → Run** and select `master`. When the job starts, it checks out the latest commit on the current repository's `master` branch. Check the exact revision in the log or the artifact's `source-commit`. Builds are manual and queued one at a time.
2. Select `amd64` for x86_64 or `arm64` for aarch64. PostgreSQL and ClickHouse are checked by default. Uncheck PostgreSQL before selecting MariaDB or openGauss. Multiple transactional databases are rejected before downloads. The plan-only checkbox validates inputs and trigger permissions without producing artifacts.
3. Download the ZIP from the completed run's artifacts. Retention is set to seven days. Check repository download permissions and save a copy before expiration. Keep credentials and customer files out of artifacts.
4. Extract the ZIP and transfer its contents into an empty directory on the target. Follow `INSTALL.txt`. This procedure supports one standalone installation per host. Back up the corresponding `.env` and data volumes together.

| Selection | Images | Configuration |
|---|---|---|
| One transactional database and ClickHouse | Web, API, both databases | Credentials and tables are initialized locally |
| ClickHouse only | Web, API, ClickHouse | SQLite on the API volume |
| One transactional database only | Web, API, selected database | Configure external ClickHouse |
| None | Web, API | SQLite by default, external ClickHouse required |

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

The installer saves the first available Web port from 4311 through 4330. An explicit `WEB_PORT` must be free. API and database ports are unpublished by default. Optional mappings are `API_PUBLISH_PORT`, `POSTGRES_PUBLISH_PORT` (use `TRANSACTIONAL_PUBLISH_PORT` for other transactional databases), `CLICKHOUSE_HTTP_PUBLISH_PORT` and `CLICKHOUSE_TCP_PUBLISH_PORT`. These bind to loopback by default. Without a bundled ClickHouse, set a container-accessible `CLICKHOUSE_URL`, database name and credentials before installation. Use `bash deploy.sh restart` after port changes. The separate custom evaluator script runner is outside this bundle.

**Maintaining dependencies**  The openEuler x86 and GitCode hosted ARM runners need Git, Bash, GNU tar, curl, xz, gzip and Python 3.8+. No Docker daemon is required. Builds use Node.js, npm and Python package sources. Offline bundles use the separate `offline-runtime` stage in the Dockerfile. Regular builds still use the `runtime` stage. The public Shanghai SWR snapshot contains UBI9, Harbor, Python, PostgreSQL and ClickHouse. Missing optional MariaDB and openGauss layers are downloaded by pinned platform digest from `mirror.gcr.io` when selected. Download or checksum failures stop the build.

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
  bash scripts/start-image.sh
```

These image overrides apply to this invocation. Save both tags in the selected environment file to reuse them on restart.

### Deploy to OpenShift

Build the matching images first. This example uses `v1-amd64`. Use `v1-arm64` for ARM nodes. The `all` option produces two separate pairs of local tags. The script uses the tag suffix to select nodes. If you use unsuffixed tags or digests, ensure the images support all eligible nodes.

Install Bash, OpenSSL and `oc` with Kustomize support. Log in to the cluster. Use an existing project and a registry accessible to the nodes. Configure push access and project pull credentials. The project needs an HTTPS Route, a default storage class and two ReadWriteOnce volumes writable by unprivileged users, 5 GiB for the app and 20 GiB for ClickHouse. No `anyuid` grant is required.

**1. Sign in and check the target project.** Use an `oc` version with browser login. Find the API address under “Copy login command” in the console. Replace the example project, tag and server. On Developer Sandbox, use the assigned project. Check for name collisions and available quota. On shared clusters also check `oc -n "$NS" get appliedclusterresourcequota`.

```bash
NS=agent-insight
TAG=v1-amd64
oc login --web --server=https://api.example.com:6443
oc whoami
oc get project "$NS"
oc -n "$NS" get deployments,services,pvc,routes
oc -n "$NS" get resourcequota,limitrange
```

**2. Push to the project registry.** With the images loaded locally, use the public registry endpoint for pushes. The subshell removes its temporary credentials on exit. Docker Desktop uses the current engine connection. In `oc` 4.22, `registry info` displays a deprecation warning. If no address is returned, use the registry endpoint from your administrator. Verify both digests and the tags in the project image streams. Skip this step if both images are already available.

```bash
(
  set -eu
  push_registry=$(oc -n "$NS" registry info --public)
  : "${push_registry:?Missing registry route}"
  auth_dir=$(mktemp -d)
  trap 'rm -rf -- "$auth_dir"' EXIT
  oc registry login --registry="$push_registry" --to="$auth_dir/config.json"
  engine=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
  for component in api web; do
    image="agent-insight-${component}:${TAG}"
    docker tag "$image" "$push_registry/$NS/$image"
    docker --host "$engine" --config "$auth_dir" push "$push_registry/$NS/$image"
  done
)
oc -n "$NS" get imagestreams
```

**3. Deploy from the same project.** Pods pull from the internal endpoint. For a separate registry or a cluster without an exposed registry Route, push under the same names to the external registry and configure project pull credentials. Replace the first two lines below with `REGISTRY=registry.example.com/team`.

```bash
pull_registry=$(oc -n "$NS" registry info --internal)
REGISTRY="${pull_registry:?Missing internal registry}/$NS"
export AGENT_INSIGHT_API_IMAGE="$REGISTRY/agent-insight-api:$TAG"
export AGENT_INSIGHT_WEB_IMAGE="$REGISTRY/agent-insight-web:$TAG"
bash scripts/start-openshift.sh "$NS"
oc -n "$NS" get pods,pvc,route
```

Nodes also pull `clickhouse/clickhouse-server:26.8`. If they cannot reach Docker Hub, run `export CLICKHOUSE_IMAGE=registry.example.com/team/clickhouse-server:26.8` before deployment, using a local mirror for the target architecture.

The script reads exported image variables from your shell. On first deployment it creates `agent-insight-ocp-secret`, configures the public URL from the Route and waits for ClickHouse before starting the application. Migrations reuse the API image. Sign in as `admin` at the HTTPS URL printed by the script. Retrieve the initial password in a trusted terminal.

```sh
oc -n "$NS" get secret agent-insight-ocp-secret -o jsonpath='{.data.PLATFORM_LOCAL_ACCOUNT_PASSWORD}' | base64 -d
echo
```

Alternatively, in your OpenShift project open **Workloads → Secrets → agent-insight-ocp-secret** and reveal only `PLATFORM_LOCAL_ACCOUNT_PASSWORD`. Keep the complete Secret and installation commands private.

**4. Verify the deployment.** Expect the migration to exit with 0, both API and Web containers and ClickHouse to be ready, both claims to be `Bound` and the login page to return HTTP 200. In restricted projects check the SCC and nonzero UID.

```bash
oc -n "$NS" get pods -o custom-columns='NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc,UID:.spec.containers[*].securityContext.runAsUser,MIGRATION:.status.initContainerStatuses[*].state.terminated.exitCode,READY:.status.containerStatuses[*].ready'
oc -n "$NS" get pvc
host=$(oc -n "$NS" get route agent-insight-ocp -o jsonpath='{.spec.host}')
curl -fsS -o /dev/null -w '%{http_code}\n' "https://$host/login"
```

Sign in and open the dashboard and trace list. Follow the [client installation guide](client-install.md) on the device that runs OpenCode. Verify that the generated command uses the Route host. Check that the device is online, run a new task and verify its input, output and call tree in Trace details. Test both HTTPS Trace delivery and WebSocket connectivity for the device.

For pending or failed Pods, run `oc -n "$NS" get events --sort-by=.metadata.creationTimestamp`. Check tags, the internal registry address and pull permissions for image failures. Check the default storage class and quotas for pending volumes. For migration errors use `oc -n "$NS" logs deployment/agent-insight-ocp -c migrate`. If the login page is unreachable, check DNS, the certificate and the Route's Admitted condition.

**5. Reapply and upgrade.** Reapplying the same version reuses the Secret and volumes. Back up the Secret and both volumes before upgrades. Rerun the script with new image tags and keep the original Secret and volumes. Each deployment uses one replica, so replacement briefly interrupts service. If a volume exists but the Secret is missing, restore it from backup first.

Repeat steps 2 and 3 for the new release, including both image exports. Changing `TAG` alone leaves previously exported values unchanged. Compare the API and Web `imageID` values below with the registry digests for the target architecture. Check that both `VOLUME` values match the pre-upgrade values. Sign in with the original account, open an earlier Trace and check that the same device reconnects and sends a fresh heartbeat.

```bash
oc -n "$NS" get pods -l app.kubernetes.io/name=agent-insight-ocp -o custom-columns='POD:.metadata.name,IMAGES:.status.containerStatuses[*].imageID'
oc -n "$NS" get pvc -o custom-columns='NAME:.metadata.name,VOLUME:.spec.volumeName'
```

## Source installation

Provide Node.js 22.13 or later, npm, Bash and a reachable ClickHouse service. The script does not install ClickHouse. A blank URL uses `http://127.0.0.1:8123`. See the [ClickHouse installation guide](https://clickhouse.com/docs/install). Building all client installers also requires Python 3.11 or later and pip.

```sh
bash scripts/start-source.sh
```

The script installs platform and Web dependencies, builds client installers and Web, runs migrations, waits for the API’s `/ready` check and starts Web in the foreground.

Complete installers are cached in `data/client-installers/<Git revision>/`. A new revision rebuilds them. Local installer source changes or missing Git metadata trigger a rebuild on each start. AutoGen builds require pip access to dependencies. For offline use, point `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` to prebuilt installers for this release, refresh them on upgrade and prepare npm and other build dependencies separately.

## Sign in and verify

1. Open `http://SERVER-IP:4311` or your configured public address. Use `admin` and the initial `PLATFORM_LOCAL_ACCOUNT_PASSWORD` from the selected file for the first login.
2. Open Traces and Client Installation. Before copying a command for a remote device, check that the address is reachable from that device.
3. For source, inspect `logs/server.log` and `logs/web.log`. For images, this example reads logs using the default environment file at the repository root.

```sh
AGENT_INSIGHT_ENV_FILE="$PWD/.env" docker compose --project-directory "$PWD" --env-file .env -f deploy/compose/platform.yaml logs api web
```

## Client installation

Open Client Installation, select a framework such as OpenCode and run the supplied `curl` command on the Agent host. The installer detects the OS. OpenCode saves the platform address and personal reporting key in `~/.agent-insight/.env`.

To upgrade, rerun the installer for the selected framework. It updates managed plugins and reporting settings, replacing or backing up conflicting components. Preserve custom settings and other accounts’ queues. Reload or restart running frameworks once their tasks finish.

Standard Agents allow multiple selections. LangChain / LangGraph, LlamaIndex and AutoGen each open their own instructions and clear other selections. Click again to collapse. Follow the displayed OTLP, application registration or Python SDK steps.

On Linux and macOS, standard installs include the collector and resident client by default. The script requests a registration token and reports collector, service and RAS queue failures individually. OpenCode uses the local executable and settings. Linux prefers the user’s systemd manager. If the probe finds no usable manager it starts a detached process. See [container recovery](client-install.md#containers-and-persistent-volumes). macOS uses a LaunchAgent. Reinstalling under the same account reuses the device identity. The installer waits for a WebSocket acknowledgment before reporting the device online.

Both methods serve `/install` and the same client packages. Custom installer directories selected with `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` must include the resident client. The host needs Node.js 20.3 or later. Registration uses HTTP or HTTPS and the device connects via `ws://` or `wss://`. Forward WebSocket traffic through any proxy.

Username-only installation defaults to off. Only on trusted private networks, set `PLATFORM_USERNAME_INSTALL_ENABLED=true` with `PLATFORM_LOCAL_ACCOUNT=1` and restart through the deployment script. Anyone who can reach this endpoint can obtain a personal collection key by username. See [Client installation (Chinese)](../../../zh/how-to/platform/client-install.md).

## Custom Benchmark datasets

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
- Skill snapshots targeting the platform runtime and optimization drafts from diagnosis. Experiments targeting an online device run on that device. See [manual candidate verification](../optimization/skills.md#deliver-a-change).

Scoring recorded Traces, connection tests and model-based scoring can use stored evidence or direct model calls. Device dispatch, Benchmark sandboxes and the optional remote interactive service use their own execution environments.

The platform starts without a model. Tasks that need one report a missing model. Replicas must share the transactional database and settings encryption key. See the [configuration reference](../../reference/platform/configuration.md).

## Custom model services

Source loads built-in Skills from `extensions/<module>/skills/`. The API image includes the same resources. In Model Registry enter the HTTP or HTTPS address reachable by the API, protocol and model name. Test and save. Back up `PLATFORM_SETTINGS_ENCRYPTION_KEY` and use the same key across replicas.

The platform does not infer reasoning effort from the model name or add gateway-specific parameters. The connection test timeout applies to health checks. Diagnosis uses the task budget. `MODEL_COMPLETION_TIMEOUT`, `MODEL_COMPLETION_TRUNCATED` and `MODEL_UPSTREAM_HTTP_ERROR` indicate generation timeout, truncated output and upstream HTTP rejection. Search logs by error ID or request ID.

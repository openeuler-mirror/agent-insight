# Run a Harbor benchmark

[简体中文](../../../zh/how-to/platform/harbor-benchmark.md) · [Deployment](deploy.md)

[Custom Benchmarks and task verification](../evaluation/develop-benchmark.md)

## Prepare the platform

The API needs Python 3.11 or newer. Its standard image ships with Python and Harbor. [Source startup](deploy.md#source-installation) checks or installs server Harbor for both grading and dataset imports. The deployment scripts configure the dataset store and generate a signing key if needed. Online deployments import SWE-bench Verified in the background by default. Standalone offline bundles use an empty list. Set `EVALUATION_HARBOR_IMPORTS` to a local list accessible inside the container to import offline datasets. Check the dataset license before use. To customize automatic imports, copy the [example](../../../../deploy/config-examples/benchmark-datasets.example.yaml) to `config/benchmark-datasets.yaml` in the deployment directory. Keep this file with your environment configuration.

## Import a local dataset (optional)

For a local task directory, generate a manifest with the correct dataset ID, revision and publication date. This example validates a local SWE-bench Verified dataset.

```sh
python3 extensions/evaluation/benchmarks/harbor/job.py manifest /path/tasks /path/harbor-store \
  --id swe-bench-verified --name 'SWE-bench Verified' --revision 1 \
  --created-at '2026-01-01T00:00:00Z' --hub swe-bench/swe-bench-verified > /path/benchmark.json
```

Point `EVALUATION_BENCHMARK_MANIFEST` at the generated manifest. Replace `/path/harbor-store` with the platform dataset directory or set `EVALUATION_HARBOR_STORE` to the corresponding persistent path. Both paths must be accessible to the API. For multiple hosts, share the frozen datasets, signing key, external database, ClickHouse and artifact storage. Run migrations from one deployment process.

## Prepare the execution device

Install Docker, the target Agent and model credentials under the execution user. [Enroll the client](client-install.md) to prepare Harbor. The client checks available capabilities at startup and on subsequent heartbeats. Benchmark requires Docker, the Harbor CLI and ATIF support. Ordinary experiments only require the Harbor library.

For OpenCode, select a named Agent reported by the device, such as `build` or `plan`. The client mounts its configuration and a matching executable in the sandbox. If the local binary is incompatible, the client retrieves the same version for the sandbox's Linux architecture. Execution stops if the configuration or matching version is unavailable. Results from older experiments that selected only `opencode` remain available. To run those cases again, create an experiment with a named Agent.

Confirm that the device reports benchmark support. Keep the same device state directory when reconnecting.

## Start a Harbor experiment

Open **Experiments → New experiment → Evaluate on a dataset**. Choose the Agent, host and model. Keep **No Skill specified**. Open the Harbor benchmark card in **Dataset** and start with one case.

```mermaid
flowchart TD
    A["Select cases and optionally enable reliability evaluation"] --> B{"Next · environment check passed?"}
    B -->|No| C["Fix the environment or go back to adjust the target"]
    C --> A
    B -->|Yes| D["Keep official scoring and add optional evaluators"]
    D --> E["Review and submit"]
    E --> F["Check progress, scores and traces in the case table"]
```

Click a case's execution status to inspect individual stages. Verify the job, score, related trace and uploaded artifacts before increasing concurrency.

### Additional evaluators

Enable device trace reporting. For benchmarks that support extra scoring, **Select evaluators** offers built-in evaluators that work without a reference answer. Published custom evaluators are available when reliability evaluation is off. The experiment records the custom configuration, version and attached grading Skills.

The platform waits up to two minutes for the trace index. Pending evaluators for one answer share a frozen trace and one server grading sandbox. Retrying one evaluator reuses the same evidence and leaves the official score and other results unchanged.

## Run a Benchmark with a Skill

In a new experiment, pinning a Skill version or selecting **Disable this Skill** disables benchmark cards. To run Harbor, return to **Evaluation method** and select **No Skill specified**. The Agent keeps its own configuration and may still load installed Skills.

To compare two pinned versions, [run separate experiments](../evaluation/skill-experiments.md#compare-versions) on the same ordinary Q&A dataset. Set a baseline in the experiment list and choose **Experiment comparison**.

Historical Harbor reports with groups still show each group's Skill version or disabled state, scored count and mean. The paired difference averages B minus A over cases scored in both groups. Each group uses its own answer, trace and grading sandbox.

## Reliability experiments

Open a Harbor benchmark in **Dataset**, enable **Reliability Evaluation**, choose perturbation categories and subtypes, and check the projected run count before selecting **Next**. Each case has repeated baseline runs and runs under the selected conditions. The environment check verifies the client protocol, perturbation catalog and Agent adapter.

The report shows overall reliability, consistency and robustness at the top. Scores from additional evaluators appear in the case table. Use **Filter perturbations** to isolate a category or subtype. Open a case to verify that the perturbation occurred and that feedback reached the model. See the [full operator guide in Chinese](../../../zh/how-to/platform/harbor-benchmark.md) for details on historical imports and reliability metrics.

The example runs one order task three times, twice without a fault and once with a tool timeout. Overall reliability is 95.0%. On smaller screens, scroll horizontally to see all six additional evaluator scores.

![Three runs of one order task, overall reliability and six additional evaluator scores](../../../images/harbor-reliability.en.png)

Select the status under **Execution progress** to check scheduling, execution, scoring and result upload. When a trace is linked, select **View execution trace** to inspect it.

![Baseline progress and the execution trace link](../../../images/harbor-progress.en.png)

## Server grading for ordinary experiments

Upgrade the server before enabling new devices. Provision Harbor 0.27.0, the Docker CLI and access to the deployment Docker daemon. Jobs using the ordinary evaluator registry, including legacy device results, historical traces and regrades, require this service. Missing images, Docker or isolation capabilities cause a failure with no host scoring fallback.

The API and verifier images share the `evaluation-runtime` stage with Node.js 22 and Python 3.12. Only the API image includes Harbor and the Docker CLI. A single Docker daemon downloads layers with matching digests only once.

The verifier has its own build target in the Dockerfile shared with the API and Web. Runtime versions are tracked in `extensions/evaluation/benchmarks/harbor/verifier-runtime.json`. To build only the verifier locally, run the following commands.

```sh
version=$(python3 -IB deploy/images/verifier_version.py) &&
arch=$(docker version --format '{{.Server.Arch}}') &&
docker buildx build --platform "linux/$arch" --load -f deploy/images/Dockerfile --target harbor-verifier -t "agent-insight-verifier:$version-$arch" .
```

See [verifier setup](deploy.md#prepare-the-verifier-image) for registry downloads and [publication instructions](deploy.md#publish-the-verifier-image) for maintainers.

Run `bash scripts/start-image.sh` to load `deploy/compose/harbor-verifier.yaml` automatically, detect the local Unix socket and its group inside the container, and verify the daemon ID. For a standalone API, set `EVALUATION_HARBOR_PYTHON` and allow the API account to use the deployment Docker CLI.

**Permissions.** The API can manage all containers on the deployment daemon. On a standard Linux Docker installation this grants [root-level privileges](https://docs.docker.com/engine/install/linux-postinstall/). Use a trusted API image. Grading containers run as UID 1000 with no Docker socket, a read-only root filesystem, all Linux capabilities dropped and privilege escalation disabled.

- Leave `EVALUATION_HARBOR_VERIFIER_IMAGE` unset or blank to use the [SWR repository bundled with the API](../../../../extensions/evaluation/benchmarks/harbor/verifier-image.json). For a trusted repository such as `registry.example.com/team/agent-insight-verifier`, the API supplies a tag based on the runtime version and API architecture. Explicit tags and digests are preserved. Each case uses an offline container with one CPU, 512 MiB of memory and 96 processes. Configure the judge model on the server. The gateway retains credentials.
- `EVALUATION_HARBOR_GRADING_CONCURRENCY` defaults to 4 per API process and accepts 1–64. Divide capacity across replicas.
- `EVALUATION_HARBOR_TRACE_WAIT_MS` defaults to 120000. Only required Trace evidence delays v5 grading. After the deadline the verifier scores the remaining items. Text checks can use the verified answer immediately.

The API checks the image in the background at startup. The default `missing` policy pulls the default or overridden registry image once if absent and logs failures without blocking startup. Set `EVALUATION_HARBOR_VERIFIER_PULL_POLICY=never` to disable pulls. Offline bundles enforce `never` and include the verifier by default. Clearing the Harbor verifier checkbox disables server sandbox grading.

Before dispatch, ordinary experiments, Skill experiments and Benchmarks with additional evaluators check the grading environment. The API retries missing images under the configured policy. Concurrent requests share the download and self-test within one API process. Successful checks are cached by local image ID. If the check fails, resolve the reported issue and retry starting the experiment. Official-only Benchmarks skip this check. Pin the same trusted digest across replicas.

The verifier image supplies runtime dependencies including Node.js, Python, OpenCode and libseccomp. Image deployments and offline bundles with grading enabled ship `verifier.mjs` and `skill_guard.py` in the API. Source deployments bundle the verifier with esbuild on first use and cache it for the lifetime of the API process. When only grading code changes, update and restart the API and reuse the compatible runtime image.

For each grading run the API mounts these two files read-only at `/app` through a temporary Docker volume. The grading container has no access to the API directory or Docker socket. The API cleans up the volume on completion, failure or cancellation.

In an ordinary experiment with a pinned Skill, case details link to the execution trace and each score's evaluator trace. While a trace is being linked, scores remain available and the page refreshes automatically. Opening an older report with a saved source Trial schedules a lookup for missing execution traces. To obtain an evaluator trace for an older score, rescore that item only if you intend to update the score.

Evaluator Skill scripts share the case container with the verifier. Each invocation gets its own process group and temporary directory, a 30-second timeout and a 16 KiB stdout limit. Scripts require Seccomp. Use trusted evaluator scripts because the container shares a filesystem across evaluators.

## Device execution for ordinary experiments

**Pause dispatch and drain outstanding commands and receipts before upgrading.** Upgrade the server and Linux or macOS clients together. Prepare the grading sandbox, restart the clients and verify that devices advertise `evaluation.execute` v5 before resuming dispatch. Only v5 accepts new evaluation commands. Benchmarks keep their existing protocol and sandbox.

Ordinary experiments have separate limits for answering and grading. Apply database migration `074-device-result-saved.sql` through the normal server upgrade process, then update clients. An updated client can accept another case after saving its answer locally and upload the receipt in the background. Earlier v5 clients release the slot when the full receipt arrives. Trace indexing and grading leave answer slots free. To verify, set answer concurrency to one and delay the first upload. The second case can score first, and the final report retains the original case order.

Apply `075-experiment-trace-links.sql` during the server upgrade. If a Jiuwen trace arrives after grading, the server continues looking for it for up to 120 seconds. Reports and case details refresh automatically. Existing Jiuwen cases with a source Trial and no linked trace get one lookup window after upgrade. Linking preserves answers and scores. You can retry individual evaluations that lacked trace evidence once the trace arrives.

Harbor creates a source Trial for ordinary experiments and Skill evaluations on fixed and registered devices. Explicit agent selections take precedence. Fixed devices and generic OpenCode targets use `DEVICE_OPENCODE_AGENT`, defaulting to `build`. OpenCode v2 advertises `multiTurn` and `skillSnapshot` separately in its v5 inventory. xiaoO and Jiuwen use the detected CLI or gateway. Enable the appropriate collector or native session tracing.

Updated devices resubmit locally saved receipts for older commands. They report interrupted execution for old commands stored without a result. Older queued commands cannot be claimed after the upgrade. Existing results remain available for viewing and regrading.

**Pinned Skill evaluations.** Choose an online device that advertises the appropriate capability. Harbor injects the selected snapshot into each Trial. Rerun the client installer to update the collector. There is no need to preinstall the Skill.

- OpenCode v2 advertises `skillSnapshot` and registers the snapshot in a temporary profile.
- xiaoO advertises `xiaooSkillSnapshot` and registers the snapshot in the project directory. Its collector hashes the complete `skill` tool output.
- Jiuwen personal and enterprise editions advertise `jiuwenSkillSnapshot`. The gateway must report the `read_file` call and complete output. Remote and enterprise gateways also need `file.upload_chunk`. Uploaded files follow gateway session retention. The shared Skill library stays unchanged.

The server verifies the name, version and digest. A case fails if load evidence is missing for a pinned version or if a Skill loads when **Disable this Skill** is selected. Regrading reuses the saved evidence.

**Device enrollment prepares one Harbor installation for ordinary experiments and Benchmarks.** The installer (`--token` or `--install-key`) follows these steps.

1. Look for a compatible installation in the configured environment, on `PATH`, under `uv tool dir`, then in older device caches. Set `DEVICE_HARBOR_PYTHON` to an interpreter or `AGENT_INSIGHT_BENCHMARK_RUNTIME` to a virtual environment with `bin/harbor`.
2. If Harbor is absent, run `uv tool install harbor --with harbor-atif2otel`. Neither package is pinned. The installer checks the CLI and required Python APIs. The same OS user can reuse the tool across platforms. If an existing installation fails these checks and no compatible alternative is available, the installer warns and leaves it unchanged. Repair the packages in the same environment or specify another environment before retrying. Use `DEVICE_HARBOR_MIRRORS` to override the package source. The online attempt has a five-minute limit.
3. On Linux only, if uv is missing or the online attempt fails, download Python 3.12 and dependencies from the same platform. The installer checks SHA-256 before extracting the bundled dependencies into the platform-specific client directory. The bundle supports x86_64 and ARM64 with glibc 2.28+, tar and gzip.

Harbor setup has a 15-minute total budget and activates the environment only after verification. If setup fails, check package and platform access and write permissions, then repeat enrollment. Experiments never install Harbor. Ordinary experiments allow 60 seconds for checks before starting the agent timer. Prepare Agents, model access, images and datasets separately.

**Jiuwen personal edition.** If the task container cannot use the installed environment, the client checks for a cached runtime matching the Jiuwen version and target architecture. For a new build, the client first checks for a compatible Linux uv executable on `PATH`, then checks cached Docker images with digests from `ghcr.io/astral-sh/uv`. It falls back to the default uv image pinned by digest. The client tests the required uv commands and options inside the build container. The first build also needs the Ubuntu build image, Python and Python packages. Subsequent experiments can reuse the prepared runtime.

**Platform builds.** Both source deployments and Docker builds run `deploy/collectors/build-client-install.mjs` to package both architectures. First builds need access to python-build-standalone releases on GitHub and files.pythonhosted.org. The build checks each file against `deploy/collectors/harbor-runtime.lock` and caches it under `${XDG_CACHE_HOME:-~/.cache}/pip/insight-harbor`. Keep generated archives out of Git. For a custom `PLATFORM_INSTALL_ARTIFACT_DIRECTORY`, generate the complete release with `node deploy/collectors/build-client-install.mjs <empty-directory>` and switch to that directory.

Local execution of ordinary experiments requires no Docker. The client uses existing agents without installing or upgrading them. Tasks run in separate working directories with the local user's privileges.

Successful runs retain prompts, answers, Harbor results and `complete.json` under `$DEVICE_CLIENT_STATE_DIRECTORY/harbor-native/<scope>/trial-*/`. A durable device queue delivers the answer digest, portable Trial record and artifact manifest with the command result. The server verifies the answer from the Trace or Jiuwen session against its SHA-256 digest. Workspaces, executables and credentials stay on the device. Manage local retention and disk usage separately.

### Verify ordinary experiments

Use a test host with the verifier image and access to the local Docker daemon. Set the two paths to the test interpreter and OpenCode v2 binary. The tests use a local model fixture and cover source restoration, historical snapshots, single-item regrading, script restrictions and an unavailable image.

```sh
export DEVICE_HARBOR_PYTHON=/path/to/harbor/bin/python
export INSIGHT_TEST_OPENCODE_V2=/path/to/opencode
export INSIGHT_TEST_HARBOR_VERIFIER_IMAGE="agent-insight-verifier:$(python3 -IB deploy/images/verifier_version.py)-$(docker version --format '{{.Server.Arch}}')"
node --import tsx --test test/ST/evaluation/harbor-job.test.mjs test/ST/evaluation/harbor-recovery.test.mjs
```

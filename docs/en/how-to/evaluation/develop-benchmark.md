# Develop a custom Benchmark

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/evaluation/develop-benchmark.md)

Use Harbor Tasks when a container provides the environment and a verifier produces a reward. Consider a new adapter for a different execution protocol, runner or result format.

## Generate a repeatable single-task manifest

Run at the repository root with Python 3.11+. This creates a temporary task asking an Agent to write the sum of 42 and 61 to a file. The verifier checks the file. Manifest generation alone starts no container or model.

```sh
set -eu
work=$(mktemp -d)
task="$work/tasks/order-total"
mkdir -p "$task/environment" "$task/tests"
cat > "$task/task.toml" <<'TOML'
version = "1.0"
[agent]
timeout_sec = 120.0
[verifier]
timeout_sec = 30.0
TOML
echo 'Write the sum of 42 and 61 as a single integer to /app/answer.txt.' > "$task/instruction.md"
printf '%s\n' 'FROM debian:bookworm-slim' 'WORKDIR /app' > "$task/environment/Dockerfile"
cat > "$task/tests/test.sh" <<'SH'
#!/bin/sh
set -eu
mkdir -p /logs/verifier
score=0
if [ -f /app/answer.txt ] && [ "$(cat /app/answer.txt)" = 103 ]; then score=1; fi
echo "$score" > /logs/verifier/reward.txt
SH
chmod +x "$task/tests/test.sh"
build_manifest() {
  python3 extensions/evaluation/benchmarks/harbor/job.py manifest "$work/tasks" "$work/store" \
    --id orders --name Orders --revision "$1" --created-at 2026-12-13T00:00:00Z
}
build_manifest 1 > "$work/manifest.json"
build_manifest 1 > "$work/repeat.json"
cmp "$work/manifest.json" "$work/repeat.json"
python3 - "$work/manifest.json" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    data = json.load(f)
assert data["adapterKey"] == data["evaluatorKey"] == "harbor"
assert data["requiredArtifacts"] == ["harbor-trial.json"]
case, = data["cases"]
payload = case["evaluationPayload"]
assert case["externalCaseId"] == payload["taskId"] == "order-total"
print(payload["taskId"], payload["datasetVersion"], payload["publicHash"])
PY
echo "$work"
```

- `instruction.md` defines the goal, `environment/Dockerfile` the runtime and `tests/test.sh` the verifier writing `/logs/verifier/reward.txt`. A claim of completion alone earns no reward.
- The [importer](../../../../extensions/evaluation/benchmarks/harbor/benchmark.py) freezes the source. Keep the store outside the input directory. Use unique task names and regular files without symlinks. `datasetVersion` identifies the snapshot, `publicHash` the task content and `revision` the release chosen by the publisher.
- In the same shell edit `instruction.md` and run `build_manifest 2 > "$work/next.json"`. Compare both `evaluationPayload` values. The task ID stays stable while both hashes change. Changing the revision alone leaves the content unchanged. Retain previous snapshots for existing experiments.

## Run on the platform

Follow [Harbor deployment](../platform/harbor-benchmark.md). Point `EVALUATION_BENCHMARK_MANIFEST` at the manifest and `EVALUATION_HARBOR_STORE` at the corresponding store. API instances share snapshots, signing key and artifact storage. Replace the temporary example paths with persistent storage. Keep custom tasks separate from official datasets.

1. Locate the dataset and `order-total`. Select a device with Docker, an Agent and a model. Run one task at concurrency one. Check acceptance, setup, answering, verification and upload.
2. Match the trial to its task, device, Trace and `harbor-trial.json`. Correct, incorrect and missing answer files should yield 1, 0 and 0. Track container build and malformed result failures separately.
3. Test reconnection. Replayed results must score only once and other tasks must not reference this artifact. For reliability runs also verify baseline and fault combinations.

## When a different protocol is necessary

The [manifest](../../../../extensions/evaluation/benchmarks/registry.json) lists Harbor. [Server assembly](../../../../apps/server/src/bootstrap/http.ts) constructs Harbor explicitly. Adding a JSON entry alone cannot supply another runtime. Review the [Benchmark service](../../../../packages/core/evaluation/interfaces/benchmark-service.ts) and [Harbor contract](../../../../packages/core/evaluation/interfaces/harbor-benchmark.ts) before implementing import, snapshots, execution plans, device capabilities, result validation and reporting. Reuse WebSocket dispatch and shared HTTP artifact upload.

Run in a Python environment with Harbor 0.27.0 and test dependencies. Inspect skips before claiming coverage of a runner.

```sh
python3 -m unittest discover -s test/UT/extensions/evaluation/harbor -p '*_test.py'
```

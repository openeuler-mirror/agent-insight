# Run a Harbor benchmark

[简体中文](../../../zh/how-to/platform/harbor-benchmark.md) · [Deployment](deploy.md)

[Custom Benchmarks and task verification](../evaluation/develop-benchmark.md)

## Prepare the platform

The API needs Python 3.11 or newer. Its standard image ships with Python and Harbor. Prepare the dataset source and license separately. To customize automatic imports, copy the [example](../../../../deploy/config-examples/benchmark-datasets.example.yaml) to `config/benchmark-datasets.yaml` in the deployment directory. Keep this file with your environment configuration.

For a local task directory, generate a manifest with the correct dataset ID, revision and publication date. This example validates a local SWE-bench Verified dataset.

```sh
python3 extensions/evaluation/benchmarks/harbor/job.py manifest /path/tasks /path/harbor-store \
  --id swe-bench-verified --name 'SWE-bench Verified' --revision 1 \
  --created-at '2026-01-01T00:00:00Z' --hub swe-bench/swe-bench-verified > /path/benchmark.json
```

Configure `EVALUATION_BENCHMARK_MANIFEST`, `EVALUATION_BENCHMARK_SIGNING_KEY` and `EVALUATION_HARBOR_STORE`. For multiple hosts, share the frozen datasets, signing key, external database, ClickHouse and artifact storage. Run migrations from one deployment process.

## Prepare the execution device

Install Docker, the target Agent and model credentials under the execution user. Provide Harbor 0.27.0, uv or Python 3.12+. You can set `AGENT_INSIGHT_BENCHMARK_RUNTIME` to a virtual environment containing `bin/harbor` before [installing the client](client-install.md).

Confirm that the device reports benchmark support. In the experiment wizard run the environment check for the selected Agent and model. Start with one case. Verify the job, score, related trace and uploaded artifacts before increasing concurrency. Keep the same device state directory when reconnecting.

See the [full operator guide in Chinese](../../../zh/how-to/platform/harbor-benchmark.md) for historical imports and reliability jobs.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createHarborBenchmark, readLegacyHarborSnapshots } from '../../../extensions/evaluation/benchmarks/harbor/index.ts';
import { createHarborImports } from '../../../extensions/evaluation/benchmarks/harbor/import-catalog.ts';
import { createBenchmarkRecords } from '../../../packages/core/evaluation/adapters/benchmark-native-postgresql.ts';
import { createManagedExperimentRecords } from '../../../packages/core/evaluation/adapters/managed-experiment-postgresql.ts';
import { createExperimentListIndex } from '../../../packages/core/evaluation/adapters/experiment-list-postgresql.ts';
import { createExperimentCatalog } from '../../../packages/core/evaluation/application/experiment-catalog.ts';
import { createHarborImportRecords } from '../../../packages/core/evaluation/adapters/harbor-import-postgresql.ts';
import { createHarborImportCatalog } from '../../../packages/core/evaluation/application/harbor-import-catalog.ts';
import { createNativeBenchmark, parseBenchmarkManifest } from '../../../packages/core/evaluation/application/benchmark-native.ts';
import { migrateLegacyHarborExperiment } from '../../../packages/core/evaluation/application/legacy-harbor-history.ts';
import { createBenchmarkCaseDiagnosisReader } from '../../../packages/core/diagnosis/adapters/benchmark-case-diagnosis.ts';
import { createFilesystemArtifactStore } from '../../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts';
import { migrateSqlite } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts';
import { createSqliteRunner } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts';
import { readSchemaPlan } from '../../../packages/core/foundation/storage/schema/schema-plan.ts';
import { httpStatusForError } from '../../../packages/core/foundation/common/errors/runtime.ts';
import { createArtifactUploadController } from '../../../apps/server/src/controllers/foundation/storage/artifact-upload.ts';
import { createEvaluationController } from '../../../apps/server/src/controllers/evaluation/evaluation.ts';
import { createExperimentController } from '../../../apps/server/src/controllers/evaluation/experiments.ts';
import { createExperimentFeedbackController } from '../../../apps/server/src/controllers/evaluation/experiment-feedback.ts';
import { benchmarkArtifactAdmissions, createBenchmarkController } from '../../../apps/server/src/controllers/evaluation/benchmark.ts';
import { createBenchmarkDeviceHandler } from '../../../apps/server/src/controllers/evaluation/benchmark-device.ts';
import { createDeviceExecutionSocket } from '../../../apps/server/src/controllers/foundation/device-protocol/device-execution-socket.ts';
import { createDeviceExecutionAuthorizer } from '../../../apps/server/src/controllers/foundation/device-protocol/device-execution.ts';
import { createHarborJobRunner } from '../../../apps/client/src/capabilities/execution/harbor-job.ts';
import { createDeviceCommandWebSocket, deviceCommandSocketUrl } from '../../../apps/client/src/communication/evaluation-websocket.ts';
import { benchmarkSpoolScope, createBenchmarkCommandHandler, openBenchmarkSpool } from '../../../apps/client/src/bootstrap/benchmark-worker.ts';
import { createDeviceCommandWorker, openDeviceCommandSpool } from '../../../apps/client/src/bootstrap/device-command-worker.ts';

async function waitFor(action, description) {
  for (let i = 0; i < 160; i++) {
    const result = await action();
    if (result) return result;
    await delay(40);
  }
  assert.fail(description);
}

function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

function exportTaskDigest(files) {
  const records = Object.keys(files).sort().map(path => `${path}\0${sha256(files[path])}\n`);
  return 'sha256:' + sha256(records.join(''));
}

test('SWE-bench Verified mirrors apply to old full snapshots when a Job selects only one Case', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'harbor-verified-ST-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const context = { workspaceId: 'default', projectId: 'default', principalId: 'owner', requestId: 'verified-system-test' };
  const store = join(directory, 'store');
  const artifacts = createFilesystemArtifactStore(join(directory, 'artifacts'));
  const harbor = createHarborBenchmark(store, artifacts);
  const imports = { store, parseManifest: parseBenchmarkManifest };
  const [defaultImport] = createHarborImports(imports);
  assert.equal(defaultImport.id, 'swe-bench-verified');
  assert.equal(defaultImport.autoImport, true);
  assert.deepEqual(createHarborImports({ ...imports, reservedIds: [defaultImport.id] }), []);
  assert.deepEqual(createHarborImports({ ...imports, reservedIds: ['manual-dataset'] }).map(entry => entry.id), [defaultImport.id]);
  const sample = createHarborImports({ ...imports,
    configPath: fileURLToPath(new URL('../../../deploy/config-examples/benchmark-datasets.example.yaml', import.meta.url)),
  });
  assert.deepEqual(sample.map(entry => entry.id),
    ['swe-bench-verified', 'terminal-bench', 'swe-bench-pro', 'livecodebench', 'aider-polyglot']);
  assert(sample.every(entry => entry.autoImport && entry.description));
  assert.equal(sample[0].digest, defaultImport.digest);
  const python = promisify(execFile);
  const { stdout } = await python('python3', ['-B', '-c', `
import argparse, json, os, sys, tomllib
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, 'extensions/evaluation/benchmarks/harbor')
from benchmark import (VERIFIED_BENCHMARK, mirror_settings, prepare_swe_base, trial_mirror_arguments,
                       verified_task_ids, write_json, xiaoo_host_model_env)
from job import create_manifest, dataset_execution_budget, agent_timeout_summary
from benchmark import declared_agent_timeouts, task_config_with_timeout_fallback
from swe_raw.sitecustomize import install

root = Path(sys.argv[1])
config = root / 'xiaoo.toml'
config.write_text('[llm]\\nprovider = "local"\\nmodel = "test"\\napi_key_env = "CUSTOM_XIAOO_KEY"\\napi_base = "https://example.invalid/v1"\\n')
with patch.dict(os.environ, {'XIAOO_CONFIG': str(config), 'CUSTOM_XIAOO_KEY': 'xiaoo-fixture-key'}, clear=True):
    connection = xiaoo_host_model_env('local/test')
    assert connection['INSIGHT_HARBOR_MODEL_API_KEY'] == 'xiaoo-fixture-key'
with patch.dict(os.environ, {'XIAOO_CONFIG': str(config), **connection}, clear=True):
    assert xiaoo_host_model_env('local/test') == connection
    assert xiaoo_host_model_env('local/test', mounted_store=True)['INSIGHT_HARBOR_MODEL_API_KEY'] == ''
store = root / 'store'
source = root / 'tasks'
# Steps inherit their Task limit unless a step declares one.
steps = {"agent": {"timeout_sec": 28800}, "steps": [{"name": "first"}, {"name": "second", "agent": {"timeout_sec": 120}}]}
limits = declared_agent_timeouts(steps)
assert [item["seconds"] for item in limits] == [28800, 120]
assert agent_timeout_summary([limits])["mixedAgentTimeouts"]
assert agent_timeout_summary([[{"seconds": None}], [{"seconds": 120}]])["mixedAgentTimeouts"]
assert agent_timeout_summary([[{"seconds": None}]]) == {"uniformAgentTimeoutSeconds": 600, "mixedAgentTimeouts": False}
assert agent_timeout_summary([[{"seconds": 28800}, {"seconds": 28800}], [{"seconds": 28800}]])["uniformAgentTimeoutSeconds"] == 28800
assert agent_timeout_summary([[{"seconds": None}], [{"seconds": 600}]]) == {"uniformAgentTimeoutSeconds": 600, "mixedAgentTimeouts": False}
version = "a" * 64
snapshot = store / "datasets" / version / "stepped"
snapshot.mkdir(parents=True)
(snapshot / "task.toml").write_text('[agent]\\ntimeout_sec = 28800\\n[[steps]]\\nname = "first"\\n[[steps]]\\nname = "second"\\n[steps.agent]\\ntimeout_sec = 120\\n')
budget_plan = {"datasetVersion": version, "taskIds": ["stepped"]}
assert dataset_execution_budget(store, budget_plan)["timeoutSeconds"] == 600 + 1200 + 28800 + 120 + 2 * 600 + 120
assert dataset_execution_budget(store, {**budget_plan, "agentTimeoutSeconds": 86400})["timeoutSeconds"] == 600 + 1200 + 2 * (86400 + 600) + 120
assert task_config_with_timeout_fallback(snapshot) is None
task_file = snapshot / "task.toml"
partial = task_file.read_text().split("[[steps]]", 1)[1]
task_file.write_text("[[steps]]" + partial)
executed_config = tomllib.loads(task_config_with_timeout_fallback(snapshot))
assert [limit["seconds"] for limit in declared_agent_timeouts(executed_config)] == [600, 120]
assert "agent" not in tomllib.loads(task_file.read_text())
assert dataset_execution_budget(store, budget_plan)["timeoutSeconds"] == 600 + 1200 + 600 + 120 + 2 * 600 + 120
# Existing agent settings and mixed-type TOML metadata survive the device-only edit.
task_file.write_text('artifacts = ["log", {source = "service", target = "/out"}]\\n[agent]\\nuser = "worker"\\n' + task_file.read_text())
expected = tomllib.loads(task_file.read_text())
expected["agent"]["timeout_sec"] = 600
assert tomllib.loads(task_config_with_timeout_fallback(snapshot)) == expected
ids = sorted(verified_task_ids())
assert len(ids) == 500
for index, task_id in enumerate(ids):
    name = 'swe-bench/' + task_id if index % 2 else task_id
    task = source / task_id
    task.mkdir(parents=True)
    (task / 'task.toml').write_text(f'[task]\\nname = "{name}"\\n')
    (task / 'instruction.md').write_text('Fixture for ' + task_id)

def manifest():
    return create_manifest(argparse.Namespace(source=source, store=store, hub=None, benchmark_key=None,
        id='verified-fixture', name='Verified fixture', revision='1', created_at='2026-01-01T00:00:00Z'))

task_id = 'swe-bench/pallets__flask-5014'
def selected(dataset):
    return next(item['evaluationPayload'] for item in dataset['cases'] if item['externalCaseId'].removeprefix('swe-bench/') == task_id.split('/')[1])

complete = selected(manifest())
# Same count and selected Case, but a different unselected Task ID.
task = source / ids[0] / 'task.toml'
task.write_text('[task]\\nname = "other-project"\\n')
different = selected(manifest())
task.write_text(f'[task]\\nname = "{ids[1]}"\\n')
duplicate = selected(manifest())  # Both spellings of one ID are present and another ID is missing.

# Task-local Verified declarations must agree and describe official, unique IDs.
declared = root / 'declared'
def declared_task(directory, name, marked):
    directory.mkdir(parents=True, exist_ok=True)
    config = f'[task]\\nname = "{name}"\\n'
    if marked:
        config += f'[metadata.insight]\\nbenchmarkKey = "{VERIFIED_BENCHMARK}"\\n'
    (directory / 'task.toml').write_text(config)
    (directory / 'instruction.md').write_text(name)
source = declared
declared_task(source / 'one', ids[0], True)
assert manifest()['cases'][0]['evaluationPayload']['benchmarkKey'] == VERIFIED_BENCHMARK
for name, marked in [('unofficial-fixture', True), (ids[1], False), ('swe-bench/' + ids[0], True)]:
    declared_task(source / 'two', name, marked)
    try:
        manifest()
    except ValueError:
        pass
    else:
        raise AssertionError('Invalid Verified subset accepted')

image = root / 'image-task'
image.mkdir()
(image / 'task.toml').write_text('[environment]\\ndocker_image = "swebench/sweb.eval.x86_64.pallets_1776_flask-5014:latest"\\n[verifier.env]\\nPYTHONPATH = "/original"\\n')
with patch.dict(os.environ, {'AGENT_INSIGHT_HOME': str(root)}, clear=True):
    settings = mirror_settings({'hub': VERIFIED_BENCHMARK + '@v1'})
    rules = settings['dataset']
    raw = 'https://raw.gitcode.com/{owner}/{repo}/raw/{commit}/{path}'
    assert rules['githubRawTemplate'] == raw
    assert all(repo.startswith('swr.cn-east-3.myhuaweicloud.com/') for repo in rules['dockerImageRepositories'])
    assert mirror_settings({'hub': 'example/fixture'})['dataset'] == {}
    with patch('benchmark.DockerPlatformProbe') as docker, patch('benchmark.prepare_swe_image') as pull:
        docker.return_value.endpoint = 'unix:///docker.sock'
        pull.return_value = 'linux/amd64'
        assert prepare_swe_base(image, rules['dockerImageRepositories']) == 'linux/amd64'
        assert pull.call_args.args[1:] == ('pallets__flask-5014', rules['dockerImageRepositories'])
    args = trial_mirror_arguments(settings, image, [])
    assert 'INSIGHT_SWE_RAW_TEMPLATE=' + raw in args
    assert 'PYTHONPATH=/opt/insight-swe-raw:/original' in args
    assert '/opt/insight-swe-raw' in args[args.index('--mounts') + 1]
    overrides = root / 'mirrors.json'
    private_raw = 'https://mirror.example/{owner}/{repo}/{commit}/{path}'
    write_json(overrides, {'datasets': {VERIFIED_BENCHMARK: {'githubRawTemplate': private_raw}}})
    os.environ['DEVICE_HARBOR_MIRRORS'] = str(overrides)
    assert mirror_settings({'benchmarkKey': VERIFIED_BENCHMARK})['dataset'] == {**rules, 'githubRawTemplate': private_raw}
    overrides.unlink()
    write_json(overrides, {'datasets': {VERIFIED_BENCHMARK: {'githubRawTemplate': '', 'dockerImageRepositories': []}}})
    assert mirror_settings({'benchmarkKey': VERIFIED_BENCHMARK})['dataset'] == {}
    (root / 'client').mkdir()
    write_json(root / 'client/harbor-verifier.json', {'pypiIndexUrl': 'https://legacy.example/simple'})
    for value, expected in [('https://current.example/simple', 'https://current.example/simple'), (None, 'https://legacy.example/simple')]:
        overrides.write_text(json.dumps({'common': {'pypiIndexUrl': value}}))
        env = mirror_settings({})['env']
        assert env['PIP_INDEX_URL'] == env['UV_DEFAULT_INDEX'] == expected

class RequestTimeout(Exception):
    pass

class OfflineRequests:
    RequestException = RequestTimeout

    def __init__(self):
        self.calls = []

    def get(self, url, **kwargs):
        self.calls.append((url, kwargs))
        raise RequestTimeout()

requests = OfflineRequests()
install(requests, raw, root)
commit = 'a' * 40
url = f'https://raw.githubusercontent.com/pallets/flask/{commit}/requirements.txt'
try:
    requests.get(url, headers={'Authorization': 'fixture-only'})
except RequestTimeout:
    pass
else:
    raise AssertionError('An unavailable Raw dependency must fail')
assert requests.calls == [
    (f'https://raw.gitcode.com/pallets/flask/raw/{commit}/requirements.txt', {'timeout': (4, 12)}),
    (url, {'headers': {'Authorization': 'fixture-only'}, 'timeout': (5, 20)}),
]
print(json.dumps({'complete': complete, 'different': different, 'duplicate': duplicate,
                  'marker': next(root.glob('insight-raw-failure-*')).name}))
`, directory]);
  const { complete, different, duplicate, marker } = JSON.parse(stdout);
  assert.equal(complete.benchmarkKey, undefined, 'the old manifest has no Verified identity');
  for (const [snapshot, key] of [[complete, 'swe-bench/swe-bench-verified'], [different, undefined], [duplicate, undefined],
    [{ ...complete, hub: 'example/other@v1' }, undefined]]) {
    const trial = { ...snapshot, runId: 'verified-run', agent: 'opencode-v2', model: 'fixture/model' };
    const { artifact } = await harbor.bundle(context, [trial], { concurrency: 1, timeoutSeconds: 600 });
    const bundle = join(directory, 'job.zip');
    await writeFile(bundle, await artifacts.read(context, artifact));
    const packed = await python('python3', ['-B', '-c', `
import io, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as job:
    plan = json.loads(job.read('plan.json'))
    with zipfile.ZipFile(io.BytesIO(job.read('task-bundles.zip'))) as tasks:
        with zipfile.ZipFile(io.BytesIO(tasks.read('verified-run.zip'))) as task:
            request = json.loads(task.read('request.json'))
    assert plan['cases'] == [request]
    print(json.dumps(request))
`, bundle]);
    assert.deepEqual(JSON.parse(packed.stdout), key ? { ...trial, benchmarkKey: key } : trial);
  }
  const trial = { ...complete, runId: 'verified-run', agent: 'opencode-v2', model: 'fixture/model' };
  for (const [snapshot, rewards, evidence, failureCode] of [
    [trial, { reward: 0 }, { [marker]: '' }, 'VERIFIER_RAW_DOWNLOAD_FAILED'],
    [trial, null, { [marker]: '' }, 'VERIFIER_RAW_DOWNLOAD_FAILED'],
    [trial, { reward: 0 }, { 'test-stdout.txt': Buffer.from('error: Failed to download wheel: dep\nRequest timed out\n').toString('base64') }, 'VERIFIER_DEPENDENCY_TIMEOUT'],
    [trial, { reward: 0 }, { [marker]: '', 'report.json': 'e30=' }, undefined],
    [{ ...trial, ...different }, { reward: 0 }, { [marker]: '' }, undefined],
  ]) {
    const result = { id: 'trial-local', task_name: snapshot.taskId, finished_at: '2026-01-01T00:00:00Z',
      agent_execution: { finished_at: '2026-01-01T00:00:00Z' }, agent_info: { name: snapshot.agent },
      config: { agent: { name: 'opencode_v2:OpenCodeV2', model_name: snapshot.model } }, verifier_result: { rewards } };
    const artifact = await artifacts.put(context, [Buffer.from(JSON.stringify({ runId: snapshot.runId, result, evidence }))]);
    const checked = await harbor.verify(context, snapshot, artifact);
    if (snapshot === trial && !failureCode) {
      for (const opencodeAgent of ['build', 'plan']) {
        const rejected = await harbor.verify(context, { ...snapshot, opencodeAgent }, artifact);
        assert.equal(rejected.failure?.code, 'HARBOR_RESULT_INVALID');
      }
    }
    if (failureCode) assert.equal(checked.failure?.code, failureCode);
    else assert.deepEqual(checked.rewards, rewards);
  }
});

test('Harbor dataset manifests reject incomplete or inconsistent exports', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'harbor-manifest-ST-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'export');
  const task = join(source, 'question');
  const store = join(directory, 'store');
  const configPath = join(directory, 'imports.json');
  const files = { 'task.toml': '[task]\nname = "example/question"\n', 'instruction.md': 'question' };
  await mkdir(task, { recursive: true });
  for (const [path, text] of Object.entries(files)) await writeFile(join(task, path), text);
  const unreadableConfig = join(directory, 'broken.yaml');
  const readBroken = () => createHarborImports({ configPath: unreadableConfig, store, parseManifest: parseBenchmarkManifest });
  assert.throws(readBroken, error => error.message.includes(unreadableConfig) && error.cause?.code === 'ENOENT');
  await writeFile(unreadableConfig, '- id: [\n');
  assert.throws(readBroken, error => error.message.includes(unreadableConfig) && error.cause?.name === 'YAMLParseError');
  await writeFile(configPath, JSON.stringify([
    { autoImport: false }, { id: 'fixture', hub: 'bad hub', autoImport: true },
    { id: 'fixture', source, autoImport: true }, { id: 'fixture', source, autoImport: false },
    { id: 'invalid-description', source, description: false, autoImport: true },
    { id: 'long-description', source, description: 'a'.repeat(201), autoImport: true },
    { id: 'manual', source: '~/datasets', autoImport: false },
  ]));
  const failures = [];
  const [entry, manual] = createHarborImports({ configPath, store, parseManifest: parseBenchmarkManifest, report: error => failures.push(error.message) });
  assert.equal(entry.id, 'fixture');
  assert.equal(manual.autoImport, false);
  assert.equal(manual.digest, sha256(JSON.stringify(['manual', ['source', join(homedir(), 'datasets')]])));
  assert.equal(failures.length, 4);
  assert.match(failures[0], /entry 2/);
  assert.match(failures[1], /entry 4/);
  assert.match(failures[2], /entry 5.*description/);
  assert.match(failures[3], /entry 6.*description/);
  for (const invalid of ['precision = -1', 'format = "unknown"', 'format = "boolean"\ntrueValue = 1\nfalseValue = 1']) {
    await writeFile(join(task, 'task.toml'), files['task.toml'] + '[metadata.insight.metrics.quality]\nlabel = "Quality"\n' + invalid);
    await assert.rejects(entry.load(new AbortController().signal), failure => /invalid metadata.insight.metrics/.test(failure.cause?.message));
  }
  await writeFile(join(task, 'task.toml'), files['task.toml']);
  const manifest = join(source, 'dataset.toml');
  await writeFile(join(source, 'metric.py'), 'example metric');
  const expectedDigest = exportTaskDigest(files);
  const badDigest = 'sha256:' + '0'.repeat(64);
  const taskRef = (name, digest = expectedDigest) => `[[tasks]]\nname = "${name}"\ndigest = "${digest}"\n`;
  for (const [refs, error] of [
    [taskRef('example/missing'), /Missing exported Harbor Task: example\/missing/],
    [taskRef('other/question'), /Exported Task name differs from Harbor dataset.toml: other\/question/],
    [taskRef('example/question', badDigest), /Harbor digest mismatch for Task example\/question/],
    [taskRef('example/question') + taskRef('other/question'), /Duplicate Task export directory/],
    [taskRef('example/question') + '[[files]]\npath = "../outside"\n', /Invalid file path/],
    [taskRef('example/question') + `[[files]]\npath = "metric.py"\ndigest = "${badDigest}"\n`, /Harbor digest mismatch for dataset file/],
  ]) {
    await writeFile(manifest, '[dataset]\nname = "example/fixture"\n' + refs);
    await assert.rejects(entry.load(new AbortController().signal), failure => error.test(failure.cause?.message));
    assert.deepEqual(await readdir(join(store, 'datasets')), [], 'validation must leave no published snapshot');
  }
});

test('published Hub tasks run in version-1 Jobs with independent official and additional scores', { timeout: 45_000 }, async t => {
  for (const [key, value] of Object.entries({ XIAOO_MCP_CONFIG: '/fixture/mcp.json', DOCKER_DEFAULT_PLATFORM: 'linux/amd64' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const directory = await mkdtemp(join(tmpdir(), 'harbor-job-ST-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'tasks');
  for (const id of ['fixture-a', 'fixture-b']) {
    const task = join(source, id);
    await mkdir(task, { recursive: true });
    await writeFile(join(task, 'task.toml'), 'version = "1.0"\n');
    await writeFile(join(task, 'instruction.md'), id);
  }
  const largeTaskAsset = Buffer.concat([Buffer.alloc(8 * 1024 ** 2), randomBytes(768 * 1024)]);
  await writeFile(join(source, 'fixture-b', 'asset.bin'), largeTaskAsset);
  const hubSource = join(directory, 'hub-export');
  await cp(source, hubSource, { recursive: true });
  await cp(join(source, 'fixture-a'), join(hubSource, 'unlisted'), { recursive: true });
  await utimes(join(hubSource, 'fixture-b', 'asset.bin'), 0, 0);
  const metric = 'raise RuntimeError("A dataset metric must not run for these per-Case scores")\n';
  await writeFile(join(hubSource, 'metric.py'), metric);
  const manifest = ['[dataset]\nname = "example/fixture"\nversion = "1.0"\n'];
  for (const id of ['fixture-b', 'fixture-a']) {
    const config = id === 'fixture-a' ? 'version = "1.0"\n[task]\nname = "example/fixture-a"\n[agent]\ntimeout_sec = 120\n' : 'version = "1.0"\n';
    await writeFile(join(hubSource, id, 'task.toml'), config);
    const files = { 'instruction.md': id, 'task.toml': config };
    if (id === 'fixture-b') files['asset.bin'] = largeTaskAsset;
    const digest = exportTaskDigest(files);
    manifest.push(`[[tasks]]\nname = "example/${id}"\ndigest = "${digest}"\n`);
  }
  manifest.push(`[[files]]\npath = "metric.py"\ndigest = "sha256:${sha256(metric)}"\n`);
  await writeFile(join(hubSource, 'dataset.toml'), manifest.join('\n'));
  const store = join(directory, 'store');
  const cli = join(directory, 'harbor-fixture');
  const openCode = join(directory, 'opencode-fixture');
  const runs = join(directory, 'runs');
  const executed = join(directory, 'executed-cases');
  const release = join(directory, 'release');
  const holdScoring = join(directory, 'hold-scoring');
  const holdMultiCaseJob = join(directory, 'hold-multiple-trials');
  const metricsOnly = join(directory, 'metrics-only');
  const downloads = join(directory, 'downloads');
  const catalogPath = join(directory, 'imports.yml');
  await writeFile(catalogPath, `# Harbor import catalogue
---
- id: fixture
  name: Harbor fixture
  hub: example/fixture@v1
  autoImport: true
- id: local-fixture
  source: tasks
  autoImport: true
- id: on-demand
  source: tasks
  autoImport: false
`);
  const jsonCatalogPath = join(directory, 'imports.json');
  await writeFile(jsonCatalogPath, JSON.stringify([
    { id: 'fixture', name: 'Harbor fixture', description: '  评测终端调试能力。  ', hub: 'example/fixture@v1', autoImport: true },
    { id: 'local-fixture', source: 'tasks', autoImport: true },
    { id: 'on-demand', source: 'tasks', autoImport: false },
  ]));
  await writeFile(cli, `#!/usr/bin/env python3
import os
import hashlib, json, shutil, sys, time, tomllib
from pathlib import Path
if sys.argv[1] == '--version':
    print('0.27.0')
    exit(0)
if sys.argv[1] == 'datasets':
    assert sys.argv[2:5] == ['download', 'example/fixture@v1', '--export']
    target = Path(sys.argv[sys.argv.index('--output-dir') + 1]) / 'fixture'
    shutil.copytree(Path(${JSON.stringify(hubSource)}), target)
    with Path(${JSON.stringify(downloads)}).open('a') as log:
        log.write('fixture\\n')
    exit(0)
assert sys.argv[1] == 'run'
assert os.environ["DOCKER_DEFAULT_PLATFORM"] == "linux/amd64" and os.environ["XIAOO_MCP_CONFIG"] == "/fixture/mcp.json"
assert os.environ["DEVICE_HARBOR_OPENCODE_AGENT"] == "build"
assert json.loads(os.environ["INSIGHT_HARBOR_OPENCODE"])["definition"]["system"] == "Build changes"
descriptor = json.loads(Path(os.environ["DEVICE_HARBOR_OPENCODE_CONFIG"]).read_text())
assert descriptor["profile"]["settings"]["commands"]["check"]["template"] == "Check the repository"
config = json.loads(Path(sys.argv[sys.argv.index('-c') + 1]).read_text())
plan = json.loads(Path(sys.argv[sys.argv.index('-c') + 1]).with_name('local-plan.json').read_text())
if 'agentTimeoutOverrideSeconds' in plan:
    assert config['agents'][0]['override_timeout_sec'] == plan['agentTimeoutOverrideSeconds']
else:
    assert 'override_timeout_sec' not in config['agents'][0]
assert config["agents"][0]["import_path"] == "opencode_v2:OpenCodeMounted"
with Path(${JSON.stringify(runs)}).open('a') as stream:
    stream.write(str(len(config['tasks'])) + '\\n')
ready = Path('ready')
ready.mkdir()
traces = Path('traces')
traces.mkdir()
for index, item in enumerate(config['tasks']):
    while len(config['tasks']) > 1 and Path(${JSON.stringify(holdMultiCaseJob)}).exists():
        time.sleep(.02)
    task = Path(item['path'])
    request = json.loads((task.parent / 'request.json').read_text())
    task_config = tomllib.loads((task / 'task.toml').read_text())
    task_name = task_config.get('task', {}).get('name', task.name)
    if 'agentTimeoutOverrideSeconds' not in plan:
        assert task_config['agent']['timeout_sec'] == (120 if request['taskId'].endswith('/fixture-a') else 600)
    assert not (task / 'metric.py').exists()
    if request['taskId'].endswith('/fixture-b'):
        with (task / 'asset.bin').open('rb') as asset:
            assert hashlib.file_digest(asset, 'sha256').hexdigest() == '${sha256(largeTaskAsset)}'
    if index == 1:
        for attempt in range(400):
            if Path(${JSON.stringify(release)}).exists():
                break
            time.sleep(.02)
        else:
            exit(4)
    started = Path('trial-started')
    started.mkdir(exist_ok=True)
    (started / request['runId']).touch()
    if len(config['tasks']) == 2:
        scoring = Path('scoring-started')
        scoring.mkdir(exist_ok=True)
        (scoring / request['runId']).touch()
        while index == 0 and Path(${JSON.stringify(holdScoring)}).exists():
            time.sleep(.02)
    with Path(${JSON.stringify(executed)}).open('a') as stream:
        print(request['runId'], file=stream)
    agent = request['agent']
    packet = {'runId': request['runId'], 'evidence': {'test-stdout.txt': 'b2s='}, 'result': {
        'id': 'trial-local', 'task_name': task_name, 'finished_at': '2026-01-01T00:00:00Z',
        'agent_execution': {'finished_at': '2026-01-01T00:00:00Z'}, 'agent_info': {'name': 'opencode-mounted'},
        'config': {'agent': {'import_path': 'opencode_v2:OpenCodeMounted', 'model_name': request['model'],
                             'kwargs': {'native_agent': 'build'}}},
        'verifier_result': {'rewards': {'quality': 0.8} if Path(${JSON.stringify(metricsOnly)}).exists() else {'reward': 0 if index else 1}}}}
    if index:
        packet['agentIssue'] = 'tool_timeout'
        packet['evidence']['reward.txt'] = 'MA=='
    temp = ready / 'next'
    temp.write_text(json.dumps(packet))
    run = request['runId']
    trace = hashlib.sha256(run.encode()).hexdigest()[:32]
    (traces / (run + '.json')).write_text(json.dumps({'resourceSpans': [{'scopeSpans': [{'spans': [{'traceId': trace}]}]}]}))
    (traces / (run + '.id')).write_text(trace + '.json')
    temp.replace(ready / (request['runId'] + '.json'))
`, { mode: 0o700 });
  const context = { workspaceId: 'default', projectId: 'default', principalId: 'owner', requestId: 'harbor-system-test' };
  const sqlite = join(directory, 'sqlite.db');
  const migrations = readSchemaPlan(decodeURIComponent(new URL('../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/', import.meta.url).pathname));
  await migrateSqlite(sqlite, migrations);
  const database = createSqliteRunner(sqlite, migrations);
  const replica = createSqliteRunner(sqlite, migrations);
  t.after(() => Promise.all([database.close(), replica.close()]));
  const imports = { configPath: catalogPath, store, harborCli: cli, parseManifest: parseBenchmarkManifest };
  const importFailures = [];
  const catalog = createHarborImportCatalog(createHarborImportRecords(database), createHarborImports(imports), error => importFailures.push(error));
  const reopened = createHarborImportCatalog(createHarborImportRecords(replica),
    createHarborImports({ ...imports, configPath: jsonCatalogPath }), error => importFailures.push(error));
  assert.deepEqual(await catalog.list(context), []);
  assert.deepEqual(await catalog.catalog(context), await reopened.catalog(context));
  while ((await Promise.all([catalog.work(context), reopened.work(context)])).some(Boolean)) {}
  const [hubDataset, localDataset] = await catalog.list(context);
  assert.equal(hubDataset.uniformAgentTimeoutSeconds, null);
  assert.equal(localDataset.uniformAgentTimeoutSeconds, 600);
  assert.deepEqual([hubDataset.id, localDataset.id], ['fixture', 'local-fixture']);
  assert.deepEqual(hubDataset.cases.map(item => item.externalCaseId), ['example/fixture-b', 'example/fixture-a']);
  assert.deepEqual(localDataset.cases.map(item => item.externalCaseId), ['fixture-a', 'fixture-b']);
  const snapshotDir = join(store, 'datasets', hubDataset.cases[0].evaluationPayload.datasetVersion);
  await rename(snapshotDir, snapshotDir + '.offline');
  assert.equal((await catalog.catalog(context)).find(item => item.id === hubDataset.id).state, 'unavailable');
  assert.deepEqual(await catalog.list(context, hubDataset.id), []);
  await assert.rejects(catalog.request(context, hubDataset.id), error => error.definition.code === 'HARBOR_SNAPSHOT_MISSING');
  await rename(snapshotDir + '.offline', snapshotDir);
  assert.equal((await catalog.catalog(context)).find(item => item.id === hubDataset.id).state, 'ready');
  const frozenFiles = join(store, 'datasets', hubDataset.cases[0].evaluationPayload.datasetVersion, '.harbor');
  assert.equal(await readFile(join(frozenFiles, 'dataset.toml'), 'utf8'), manifest.join('\n'));
  assert.equal(await readFile(join(frozenFiles, 'metric.py'), 'utf8'), metric);
  assert.deepEqual(await reopened.list(context), await catalog.list(context));
  assert.deepEqual(importFailures, []);
  assert.equal(await readFile(downloads, 'utf8'), 'fixture\n');
  const conflictingConfig = join(directory, 'conflicting-import.json');
  await writeFile(conflictingConfig, JSON.stringify([{ id: 'fixture', source: 'tasks', autoImport: true }]));
  const conflict = createHarborImportCatalog(createHarborImportRecords(replica), createHarborImports({ ...imports, configPath: conflictingConfig }),
    error => importFailures.push(error));
  await conflict.work(context);
  assert.equal(importFailures.length, 1, 'a published ID rejects a different source');
  assert.deepEqual(await conflict.list(context), []);
  const [existing] = await catalog.list(context);
  const legacyId = 'legacy-fixture';
  const legacyConfig = join(directory, 'legacy-import.json');
  await mkdir(join(store, 'manifests'), { recursive: true });
  await writeFile(join(store, 'manifests', legacyId + '.json'), JSON.stringify({ source: { kind: 'hub', value: 'example/fixture@v1' },
    manifest: { ...existing, id: legacyId } }));
  await writeFile(legacyConfig, JSON.stringify([{ id: legacyId, hub: 'example/fixture@v1', autoImport: true }]));
  const legacy = createHarborImportCatalog(createHarborImportRecords(replica), createHarborImports({ ...imports, configPath: legacyConfig }),
    error => importFailures.push(error));
  assert.equal(await legacy.work(context), true);
  assert.deepEqual(await legacy.list(context), [{ ...existing, id: legacyId }]);
  assert.equal(await readFile(downloads, 'utf8'), 'fixture\n', 'an existing frozen snapshot does not download again');
  assert.equal((await reopened.catalog(context)).find(item => item.id === 'on-demand').state, 'available');
  await Promise.all([catalog.request(context, 'on-demand'), reopened.request(context, 'on-demand')]);
  assert.equal((await reopened.catalog(context)).find(item => item.id === 'on-demand').state, 'importing');
  assert.equal(await reopened.work(context), true);
  assert.deepEqual((await catalog.catalog(context)).find(item => item.id === 'on-demand'), {
    id: 'on-demand', name: 'on-demand', state: 'ready', datasetId: 'on-demand', caseCount: 2,
  });
  const artifacts = createFilesystemArtifactStore(join(directory, 'artifacts'));
  const cappedHarbor = createHarborBenchmark(store, artifacts, 'python3', 8 * 1024 ** 2);
  assert.deepEqual(await cappedHarbor.readDatasetAgentTimeout(localDataset.cases.map(row => row.evaluationPayload)),
    { uniformAgentTimeoutSeconds: 600, mixedAgentTimeouts: false });
  assert.deepEqual(await cappedHarbor.readDatasetAgentTimeout(hubDataset.cases.map(row => row.evaluationPayload)),
    { uniformAgentTimeoutSeconds: null, mixedAgentTimeouts: true });
  await assert.rejects(cappedHarbor.bundle(context, [{ ...hubDataset.cases[0].evaluationPayload,
    runId: 'capped-task', agent: 'opencode-v2', model: 'fixture/model' }], { concurrency: 1, timeoutSeconds: 2 }),
  error => {
    assert.equal(error.definition.code, 'HARBOR_TASK_BUNDLE_TOO_LARGE');
    assert.equal(httpStatusForError(error.definition.category), 413);
    assert.match(error.message, /^example\/fixture-b · \d+ B > 8388608 B$/);
    return true;
  });
  const clientId = 'registered-device';
  const token = 'isolated-device-credential-for-the-harbor-test';
  const traces = new Map();
  const judged = new Map();
  const customJudges = [];
  let customResolutions = 0;
  const frozen = new Map();
  let indexed = false;
  const firstRef = { key: 'trace-fixture', version: '2' };
  const secondRef = { key: 'failed-fixture', version: '1' };
  const customRef = { key: 'custom-llm', version: 'v2' };
  const refs = [firstRef, secondRef];
  const registry = {
    list: () => refs.map(ref => ({ ...ref, required: ['trajectory'] })),
    get: ref => refs.some(item => item.key === ref.key && item.version === ref.version) ? {
      ...ref, required: ['trajectory'],
      async evaluate(actor, input, reader) {
        assert.equal(actor.principalId, context.principalId);
        const traceId = input.trajectory.traceId;
        assert.equal(input.output, traceId);
        assert.equal((await reader.read(actor, input.trajectory)).items[0].attributes.finalResult, traceId);
        const key = ref.key + ':' + traceId;
        judged.set(key, (judged.get(key) ?? 0) + 1);
        if (ref.key === secondRef.key) throw new Error('Fixture evaluator failure');
        return { caseId: input.caseId, evaluator: ref, status: 'scored', score: 77, minimum: 0, maximum: 100 };
      },
    } : undefined,
  };
  const records = createBenchmarkRecords(database);
  let benchmarkAgents;
  const benchmarkOptions = { records, artifacts, importedManifests: catalog.list, importedDatasetDescription: catalog.description,
    harborExecutionLeaseMs: 1_000,
    signingKey: 'harbor-test-only-signing-key-32-bytes', harbor: createHarborBenchmark(store, artifacts), devices: {
      async listRegistered() { return [{ id: clientId, name: 'Harbor', hostname: null, status: 'online', platforms: [{ id: 'opencode', models: ['fixture/model'],
        evaluationAgents: [{ id: 'build', label: 'build', models: [] }], benchmarkAgents }] }]; },
    }, additionalEvaluation: {
      evaluators: registry,
      custom: {
        async resolve(actor, id, version) {
          customResolutions++;
          assert.equal(actor.principalId, context.principalId);
          assert.equal(id, customRef.key);
          assert.equal(version, customRef.version);
          return { id, version, name: 'Custom judge', systemPrompt: 'Frozen rubric for {{ dataset_input }}', skills: [{ name: 'fixture', rubric: 'Frozen Skill rubric' }] };
        },
        async judge(_actor, prompt) {
          assert.match(prompt, /Frozen rubric for fixture-[ab]/);
          assert.match(prompt, /Frozen Skill rubric/);
          customJudges.push(prompt);
          return '{"score":61,"reason":"Fixture custom score"}';
        },
      },
      async freezeTrace(actor, traceId) {
        if (!indexed || ![...traces.values()].includes(traceId)) return;
        assert(!frozen.has(traceId), 'freeze the same trace once per Case Run');
        async function* bytes() { yield Buffer.from(traceId); }
        const artifact = await artifacts.put(actor, bytes());
        frozen.set(traceId, artifact);
        return { artifact, output: traceId };
      },
      async readTrajectory(_actor, traceId, artifact) {
        assert.deepEqual(artifact, frozen.get(traceId), 'every evaluator consumes the same immutable snapshot');
        const root = { spanId: 'root', name: 'trial', attributes: { finalResult: traceId }, startTimeUnixNano: '1' };
        return { trajectory: { traceId, artifact }, reader: { async read() { return { items: [root] }; } } };
      },
    }, reporter: error => {
      if (error.message !== 'Fixture evaluator failure') t.diagnostic(String(error));
    } };
  const oldManifest = { ...localDataset };
  oldManifest.uniformAgentTimeoutSeconds = null;
  oldManifest.mixedAgentTimeouts = false;
  const oldService = createNativeBenchmark({ ...benchmarkOptions, manifest: oldManifest });
  const oldAsset = await oldService.dataset(context);
  assert.equal(oldAsset.benchmark.uniformAgentTimeoutSeconds, 600);
  assert.equal(oldManifest.uniformAgentTimeoutSeconds, null);
  const benchmark = createNativeBenchmark(benchmarkOptions);
  const withPreparation = createNativeBenchmark({ ...benchmarkOptions, harborPreflight: true });
  const api = createBenchmarkController(benchmark, async () => context, undefined, benchmark);
  const feedbackApi = createExperimentFeedbackController(benchmark.feedback, async () => context, 16 * 1024, benchmark.recognizesExperiment);
  const datasetApi = createEvaluationController({
    async list() { return { items: [{ id: 'ordinary-dataset' }] }; },
  }, { authorize: async () => context, maxBodyBytes: 4 * 1024 ** 2, evaluators: registry, benchmark, harborCatalog: catalog });
  const experimentApi = createExperimentController({}, async () => context,
    createExperimentCatalog({ list: async () => [] }, benchmark, createExperimentListIndex(database, true)), benchmark);
  const upload = createArtifactUploadController(artifacts, benchmarkArtifactAdmissions(benchmark.artifactUpload), 4 * 1024 ** 2);
  let dropNextCaseReceipt = false;
  let droppedCaseReceipt = false;
  let traceUploadFailure;
  let failedTraceUploads = 0;
  let httpCompletions = 0;
  let stalledUpload;
  let uploadOutage;
  let stalledProgress;
  let deviceWire;
  const caseFrames = [];
  const trialStarts = new Map();
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (['datasets', 'evaluators', 'benchmark/dataset-catalog'].some(route =>
        url.pathname.startsWith('/v1/projects/default/evaluation/' + route))) {
        await datasetApi(req, res, url, context.requestId);
        return;
      }
      if (url.pathname === '/v1/projects/default/observation/otlp/v1/traces') {
        assert.equal(req.headers.authorization, 'Bearer fixture-project-capture-key');
        if (traceUploadFailure) {
          failedTraceUploads++;
          res.writeHead(traceUploadFailure).end('{}');
          return;
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const trace = JSON.parse(Buffer.concat(chunks).toString()).resourceSpans[0].scopeSpans[0].spans[0].traceId;
        const key = req.headers['idempotency-key'];
        assert(key.startsWith('harbor-trace-br-'));
        assert.equal(traces.get(key) ?? trace, trace);
        traces.set(key, trace);
        res.writeHead(200, { 'X-Agent-Insight-Trace-Id': trace }).end('{}');
        return;
      }
      if (req.method === 'POST' && /\/benchmark\/runs\/[^/]+\/complete$/.test(url.pathname)) httpCompletions++;
      if (uploadOutage && req.headers['x-artifact-resource'] === uploadOutage.runId) {
        uploadOutage.digests.push(req.headers['x-artifact-sha256']);
        if (uploadOutage.offline) {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          assert.equal('sha256:' + sha256(Buffer.concat(chunks)), req.headers['x-artifact-sha256']);
          res.writeHead(503).end();
          return;
        }
      }
      if (stalledUpload && req.headers['x-artifact-resource'] === stalledUpload.runId) {
        stalledUpload.arrived = true;
        await stalledUpload.promise;
      }
      if (await api(req, res, url, context.requestId) || await feedbackApi(req, res, url, context.requestId) ||
          await experimentApi(req, res, url, context.requestId) ||
          await upload(req, res, url, context.requestId)) return;
      res.writeHead(404).end();
    } catch (error) {
      res.writeHead(error.definition ? httpStatusForError(error.definition.category) : 500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ code: error.definition?.code ?? 'TEST_ERROR' }));
    }
  });
  const realHandler = createBenchmarkDeviceHandler(withPreparation, request => ({ ...request, principalId: request.ownerId }));
  const commands = [];
  const acknowledgements = new Map();
  const caseProgressAtAcknowledgement = new Map();
  let reconnectGate;
  const socket = createDeviceExecutionSocket(server, { projectId: 'default', scanIntervalMs: 60, heartbeatIntervalMs: 120,
    authorize: createDeviceExecutionAuthorizer({ projectId: 'default', resolve: async (_project, credential) => credential === token
      ? { clientId, principalId: 'owner' } : undefined }), defaultCapability: { type: 'benchmark.execute', version: '1' },
    handlers: [{ ...realHandler,
      async progress(actor, deviceId, frame) {
        if (stalledProgress?.messageId === frame.messageId) {
          stalledProgress.arrived = true;
          await stalledProgress.promise;
        }
        const response = await realHandler.progress(actor, deviceId, frame);
        for (const [id, time] of Object.entries(frame.progress.startedAtByRunId ?? {})) trialStarts.set(id, time);
        return response;
      },
      async acknowledge(actor, deviceId, frame) {
        if (reconnectGate?.messageId === frame.messageId) await reconnectGate.promise;
        const state = await realHandler.acknowledge(actor, deviceId, frame);
        if (state === 'received') {
          acknowledgements.set(frame.messageId, (acknowledgements.get(frame.messageId) ?? 0) + 1);
          if (!caseProgressAtAcknowledgement.has(frame.messageId)) {
            const command = commands.find(item => item.messageId === frame.messageId && item.input.kind === 'harbor-job');
            if (command) {
              const report = await benchmark.report(context, command.correlationId, {});
              caseProgressAtAcknowledgement.set(frame.messageId, report.cases.map(row => [row.runStatus, row.trialStarted]));
            }
          }
        }
        return state;
      },
      async claim(...args) {
        const command = await realHandler.claim(...args);
        if (command) commands.push(command);
        return command;
      },
      async complete(actor, deviceId, frame) {
        const receipt = await realHandler.complete(actor, deviceId, frame);
        if (frame.result.kind === 'harbor-case') {
          caseFrames.push(frame);
          if (dropNextCaseReceipt) {
            dropNextCaseReceipt = false;
            droppedCaseReceipt = true;
            deviceWire.destroy();
          }
        }
        return receipt;
      },
    }], onError: error => t.diagnostic(String(error)),
  });
  server.on('upgrade', (_req, connection) => { deviceWire = connection; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { clientId, token, projectId: 'default', url: 'http://127.0.0.1:' + server.address().port };
  const state = join(directory, 'client');
  const spool = await openBenchmarkSpool(state, benchmarkSpoolScope(config));
  const commandSpool = await openDeviceCommandSpool(state, 'commands');
  await writeFile(openCode, `#!${process.execPath}
const command = process.argv[4];
if (process.argv[2] === '--version') console.log('2.2.0');
else if (command === 'agent.list') console.log(JSON.stringify([{ id: 'build', mode: 'primary', system: 'Build changes' }]));
else if (command === 'config.get') console.log(JSON.stringify({ data: [
  { type: 'document', info: { commands: { check: { template: 'Check the repository' } } } },
] }));
else if (command === 'model.list') console.log(JSON.stringify([
  { enabled: true, providerID: 'fixture', id: 'model', package: '@opencode/ai/providers/fixture', settings: { apiKey: 'fixture' } },
]));
else process.exitCode = 1;
`, { mode: 0o700 });
  const runnerConfig = { binary: cli, openCode, cache: join(directory, 'cache'), captureKey: 'fixture-project-capture-key' };
  const run = await createHarborJobRunner(runnerConfig, config);
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), token, config.projectId,
    [{ type: 'benchmark.execute', version: '1', inventory: { harborJob: true } }]);
  const handler = createBenchmarkCommandHandler(spool, channel, config, undefined, run);
  const worker = createDeviceCommandWorker(commandSpool, channel, [handler]);
  const stop = new AbortController();
  let traceStop = new AbortController();
  let traceDone = run.deliverTraces(AbortSignal.any([traceStop.signal, stop.signal]));
  t.after(async () => {
    stalledProgress?.release();
    stop.abort();
    channel.close();
    await socket.close();
    await new Promise(resolve => server.close(resolve));
  });
  const workerDone = (async () => {
    while (!stop.signal.aborted) await worker.work(stop.signal);
  })().catch(error => { if (!stop.signal.aborted) throw error; });
  workerDone.catch(() => undefined);
  const asset = await benchmark.dataset(context);
  assert.equal(asset.description, '');
  const restarted = createNativeBenchmark({
    ...benchmarkOptions, importedManifests: reopened.list, importedDatasetDescription: reopened.description,
  });
  assert.deepEqual(await restarted.dataset(context, asset.revision, asset.id), { ...asset, description: '评测终端调试能力。' });
  assert.equal((await restarted.listDatasets(context)).find(item => item.id === asset.id).description, '评测终端调试能力。');
  assert.equal(await reopened.work(context), false);
  assert.equal(await readFile(downloads, 'utf8'), 'fixture\n');
  assert.equal(asset.benchmark.supportsAdditionalEvaluators, true);
  assert.deepEqual(asset.cases.find(row => row.externalCaseId === 'example/fixture-a').values.harborAgentTimeouts, [{ seconds: 120 }]);
  const lists = config.url + '/v1/projects/default/evaluation/datasets';
  let cursor;
  for (const id of ['fixture', 'local-fixture', 'on-demand', 'ordinary-dataset']) {
    const page = await (await fetch(lists + '?limit=1' + (cursor ? '&cursor=' + cursor : ''))).json();
    assert.deepEqual(page.items.map(item => item.id), [id]);
    cursor = page.nextCursor;
  }
  const local = await (await fetch(lists + '/local-fixture?revision=1')).json();
  assert.equal(local.id, 'local-fixture');
  assert.equal(local.benchmark.uniformAgentTimeoutSeconds, 600);
  assert.equal(asset.benchmark.uniformAgentTimeoutSeconds, undefined);
  assert.equal(asset.benchmark.mixedAgentTimeouts, true);
  const datasetCatalogUrl = config.url + '/v1/projects/default/evaluation/benchmark/dataset-catalog';
  const { items: catalogItems } = await (await fetch(datasetCatalogUrl)).json();
  assert.equal(catalogItems.find(item => item.id === 'on-demand').state, 'ready');
  const catalogAcceptance = await fetch(datasetCatalogUrl + '/on-demand/import', { method: 'POST' });
  assert.equal(catalogAcceptance.status, 202);
  const evaluatorsUrl = config.url + '/v1/projects/default/evaluation/evaluators';
  const { items: standardEvaluators } = await (await fetch(evaluatorsUrl)).json();
  assert(standardEvaluators.every(item => !item.benchmarkDataset));
  const { items: allEvaluators } = await (await fetch(evaluatorsUrl + '?includeBenchmark=1')).json();
  assert.deepEqual(allEvaluators.find(item => item.key === 'benchmark:' + asset.id)?.benchmarkDataset,
    { id: asset.id, name: asset.name }, 'automatically published Harbor datasets have a matching official evaluator');
  assert(allEvaluators.some(item => item.benchmarkDataset?.id === 'on-demand'));
  const historicalId = 'bexp_' + 'c'.repeat(32);
  const oldTraceId = '1'.repeat(32);
  const historical = { id: historicalId, name: 'Historical Benchmark', state: 'done', runId: 'old-run',
    createdAt: '2026-01-01T00:00:00.000Z', datasetId: hubDataset.id, datasetName: hubDataset.name,
    hub: 'example/fixture@v1', platform: 'opencode', agent: 'build', model: 'fixture/model', timeoutSeconds: 2, concurrency: 1, clientId,
    cases: [{ id: 'legacy-case', input: 'fixture-b', taskId: hubDataset.cases[0].externalCaseId,
      datasetVersion: hubDataset.cases[0].evaluationPayload.datasetVersion, runId: 'old-trial', evaluationId: 'old-score',
      score: 100, verdict: 'pass', traceId: 'jiuwen-' + oldTraceId }] };
  const snapshots = await readLegacyHarborSnapshots(store, 'python3', historical.cases);
  assert.equal(snapshots[0].publicHash, hubDataset.cases[0].evaluationPayload.publicHash);
  const migrated = await migrateLegacyHarborExperiment(context, records, historical, snapshots);
  assert.equal(migrated.missingSnapshots, 0);
  // Simulate a Case imported by the previous migration version, with a comment added later in the new app.
  await records.changeExperiment(context, historicalId, record => { delete record.legacyHistoryVersion; return { value: undefined }; });
  const feedback = benchmark.feedback;
  const laterComment = await feedback.createComment(context, historicalId, { kind: 'experiment' }, 'New application comment');
  const legacyCase = historical.cases[0];
  const review = { humanScore: 82, humanReason: 'Historical review', humanBy: 'old-owner', humanAt: historical.createdAt };
  Object.assign(legacyCase, { officialResultId: 'old-official-slot', officialReview: { ...review, humanScore: 95 },
    nativeMetrics: { reward: 1, quality: 0.8 }, primaryMetric: { key: 'reward', value: 1 },
    additional: [{ slotId: 'old-extra-slot', result: { caseId: legacyCase.id, evaluator: customRef,
      status: 'scored', score: 71, minimum: 0, maximum: 100, evidence: { summary: 'Historical extra score' } }, review }] });
  historical.evaluators = [customRef];
  historical.comments = [{ id: 'old-comment', body: 'Historical comment', author: context.principalId, createdAt: historical.createdAt,
    caseId: legacyCase.id, resultId: 'old-extra-slot' }];
  assert.deepEqual(await migrateLegacyHarborExperiment(context, records, historical, snapshots), { ...migrated, missingEvaluators: [customRef] });
  assert.deepEqual(await migrateLegacyHarborExperiment(context, undefined, historical, snapshots), { ...migrated, missingEvaluators: [customRef] });
  await assert.rejects(benchmark.prepare(context, { sourceExperimentId: historicalId, requestId: 'missing-custom' }),
    error => error.definition?.code === 'HARBOR_LEGACY_EVALUATOR_SNAPSHOT_MISSING');
  historical.customEvaluatorSnapshots = { schemaVersion: 1, cards: { [customRef.key]: {
    id: customRef.key, name: 'Historical judge', evaluatorType: 'LLM', llmConfig: {
      systemPrompt: 'Frozen rubric for {{ dataset_input }}', skills: [{ name: 'fixture', rubric: 'Frozen Skill rubric' }],
    },
  } } };
  assert.deepEqual(await migrateLegacyHarborExperiment(context, records, historical, snapshots), migrated);
  assert.deepEqual((await records.getExperiment(context, historicalId)).pinnedAdditionalEvaluators.map(({ id, version }) => ({ key: id, version })), [customRef]);
  const historicalReportUrl = config.url + '/v1/projects/default/evaluation/benchmark/experiments/' + historicalId;
  const historicalReport = await (await fetch(historicalReportUrl)).json();
  assert.equal(historicalReport.metrics.averageScore.value, 100);
  assert.equal(historicalReport.cases[0].execution.traceId, oldTraceId);
  assert.equal(historicalReport.cases[0].caseId, historical.cases[0].id);
  assert.deepEqual(historicalReport.cases[0].nativeMetrics, legacyCase.nativeMetrics);
  const historicalOverview = await benchmark.overview(context, historicalId);
  const legacyExtra = historicalOverview.results.find(result => result.evaluator.key === customRef.key);
  assert.equal(legacyExtra.score, 71);
  assert.equal(legacyExtra.humanScore, 82);
  assert.equal(historicalOverview.results.find(result => result.evaluator.key === 'harbor').humanScore, 95);
  assert.deepEqual((await feedback.listComments(context, historicalId, { kind: 'result', id: legacyExtra.id })).items.map(item => item.id), ['old-comment']);
  assert.deepEqual((await feedback.listComments(context, historicalId, { kind: 'experiment' })).items.map(item => item.id), [laterComment.id]);
  await feedback.deleteComment(context, historicalId, 'old-comment');
  await migrateLegacyHarborExperiment(context, records, historical, snapshots);
  assert.deepEqual((await feedback.listComments(context, historicalId, { kind: 'result', id: legacyExtra.id })).items, []);
  const readDiagnosis = createBenchmarkCaseDiagnosisReader(benchmark);
  const legacyDiagnosis = await readDiagnosis(context, historicalId, legacyCase.id);
  assert.equal(legacyDiagnosis.input, legacyCase.input);
  assert.equal(legacyDiagnosis.results.length, 2);
  await waitFor(async () => (await benchmark.targets(context, asset.id, asset.revision)).items[0].ready, 'Harbor capability was not registered');
  await benchmark.deviceSocket.unregister(context, clientId);
  const { items: [withdrawnTarget] } = await benchmark.targets(context, asset.id, asset.revision);
  assert.equal(withdrawnTarget.ready, false);
  assert.deepEqual(withdrawnTarget.missingCapabilities, ['harbor-job']);
  await benchmark.deviceSocket.register(context, clientId, true);
  benchmarkAgents = [];
  const { items: [targetWithoutNamedAgents] } = await benchmark.targets(context, asset.id, asset.revision);
  assert.deepEqual(targetWithoutNamedAgents.agents, []);
  assert.deepEqual(targetWithoutNamedAgents.models, ['fixture/model']);
  assert.deepEqual(targetWithoutNamedAgents.agentModels, {});
  benchmarkAgents = undefined;
  let retriedCase;
  let sourceExperimentId;
  for (const count of [1, 2]) {
    const selection = { clientId, platform: 'opencode', agent: 'build', model: 'fixture/model', ...(count === 1 && { timeoutSeconds: 2 }),
      concurrency: 2, caseIds: asset.cases.slice(0, count).map(row => row.id) };
    const prep = await benchmark.prepare(context, { ...selection, requestId: 'prep-' + count, datasetId: asset.id, mode: 'trigger' });
    assert.equal(prep.state, 'ready');
    const draft = { name: 'Harbor ' + count, plan: { ...selection, mode: 'benchmark',
      adapterKey: 'harbor', evaluatorKey: 'harbor', dataset: { id: asset.id, revision: asset.revision, digest: asset.digest },
      ...(count === 1 && { agentOptions: { runtimeKey: 'legacy-options', definitionDigest: 'sha256:' + '0'.repeat(64), values: {} } }),
      additionalEvaluators: [...refs, customRef],
      environment: { taskId: prep.taskId, contextDigest: prep.contextDigest } } };
    const experiment = await benchmark.create(context, draft, 'experiment-' + count);
    assert.equal(experiment.plan.agentOptions, undefined);
    assert.deepEqual(await benchmark.create(context, draft, 'experiment-' + count), experiment);
    if (count === 1) sourceExperimentId = experiment.id;
    dropNextCaseReceipt = count === 2;
    if (count === 2) await writeFile(holdScoring, 'hold');
    const job = await benchmark.start(context, experiment.id, 'begin');
    const readReport = async () => (await fetch(config.url + '/v1/projects/default/evaluation/benchmark/experiments/' + experiment.id)).json();
    if (count === 2) {
      const report = await waitFor(async () => {
        const status = await readReport();
        return status.cases.some(row => row.scoringStartedAt !== undefined) && status;
      }, 'The active verifier was not reported before the score was returned');
      const marked = report.cases.filter(row => row.scoringStartedAt !== undefined);
      assert.equal(marked.length, 1);
      const [scoring] = marked;
      assert.equal(scoring.runStatus, 'running_agent');
      assert.equal(scoring.score, null);
      assert(scoring.scoringStartedAt >= scoring.timing.startedAt);
      const command = commands.find(item => item.input.jobId === job.id);
      const progress = { kind: 'harbor-job', completedTrials: 0, scoringStartedAtByRunId: { 'unrelated-run': Date.now() } };
      await assert.rejects(benchmark.progressHarborJob(context, clientId, command.messageId, command.attempt, progress),
        error => error.definition.code === 'HARBOR_JOB_PROGRESS_INVALID');
      const owner = { ...context, ownerId: context.principalId };
      await assert.rejects(realHandler.progress(owner, clientId, { messageId: command.messageId, attempt: command.attempt,
        progress: { ...progress, scoringStartedAtByRunId: { [scoring.execution.runId]: 'invalid' } } }),
      error => error.definition.code === 'HARBOR_JOB_PROGRESS_INVALID');
      await benchmark.progressHarborJob(context, clientId, command.messageId, command.attempt,
        { ...progress, scoringStartedAtByRunId: { [scoring.execution.runId]: Date.now() }, startedRunIds: [] });
      assert.equal((await readReport()).cases.find(row => row.caseId === scoring.caseId).scoringStartedAt, scoring.scoringStartedAt);
      await rm(holdScoring);
    }
    const first = await waitFor(async () => {
      while (await benchmark.work('default')) {}
      const report = await readReport();
      return report.outcomes.pass === 1 && report;
    }, 'The first Trial did not score independently');
    assert.equal(first.progress.pending, count - 1);
    assert.equal(first.status, 'running', 'additional scoring keeps report polling active');
    if (count === 1) {
      assert.equal(await benchmark.workAdditional(context), true);
      assert.equal(judged.size, 0, 'wait for the trace index before invoking evaluators');
      indexed = true;
    }
    const command = commands[count - 1];
    assert.equal(command.type, 'benchmark.execute');
    assert.equal(command.version, '1');
    assert.equal(command.input.kind, 'harbor-job');
    assert.equal(command.input.jobId, job.id);
    assert.deepEqual(command.input.selection, { platform: 'opencode', agent: 'build', model: 'fixture/model' });
    assert.equal(command.input.runIds.length, count);
    assert.deepEqual(caseProgressAtAcknowledgement.get(command.messageId),
      Array.from({ length: count }, () => ['running_agent', false]), 'every Case waits for its own start confirmation after the Job is acknowledged');
    if (count === 2) {
      assert.equal(first.cases.find(row => row.outcome === 'pass').trialStarted, true);
      assert.equal(typeof first.cases.find(row => row.outcome === 'pass').scoringStartedAt, 'number');
      assert.equal(first.cases.find(row => row.outcome !== 'pass').trialStarted, false);
      const records = createBenchmarkRecords(replica);
      const locator = await records.lookup(context.projectId, 'execution', command.messageId);
      await waitFor(async () => (await records.getCase(locator)).harborJob.progress?.completedTrials === 1,
        'the platform did not record the first Trial progress');
      const firstCase = first.cases.find(row => row.outcome === 'pass');
      // Recreate a receipt stored by an older client before its scoring frame arrived.
      await records.changeCase(locator, row => { delete row.result.scoringStartedAt; });
      await benchmark.progressHarborJob(context, clientId, command.messageId, command.attempt,
        { kind: 'harbor-job', completedTrials: 1, scoringStartedAtByRunId: { [firstCase.execution.runId]: firstCase.scoringStartedAt } });
      assert.equal((await readReport()).cases.find(row => row.caseId === firstCase.caseId).scoringStartedAt, firstCase.scoringStartedAt);
      assert(trialStarts.has(first.cases.find(row => row.outcome === 'pass').execution.runId));
      const replays = caseFrames.filter(frame => frame.messageId === command.messageId);
      assert.equal(replays.length, 2, 'a lost WebSocket receipt replays the Case result');
      assert.deepEqual(replays[0].result, replays[1].result);
      assert.equal(replays[0].attempt, replays[1].attempt);
      assert.notEqual(replays[0].requestId, replays[1].requestId);
      assert.equal(httpCompletions, 0, 'the upgraded client uses WebSocket for Case results');
      const { runId, completion } = replays[0].result;
      const response = await fetch(config.url + '/v1/projects/default/evaluation/benchmark/runs/' + runId + '/complete', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + command.input.callbackToken },
        body: JSON.stringify(completion),
      });
      assert.equal(response.status, 200, 'a legacy HTTP replay shares the WebSocket receipt');
      assert.equal((await response.json()).evaluationRunId, first.cases.find(row => row.execution.runId === runId).evaluation.evaluationId);
      await delay(1_100);
      assert.equal(await benchmark.workHarbor(context), false, 'WebSocket heartbeat keeps the active Job leased');
      const bundle = await fetch(config.url + '/v1/projects/default/evaluation/benchmark/artifacts/' + command.messageId +
        '/content?view=harbor-job-tasks', { headers: { Authorization: 'Bearer ' + command.input.callbackToken } });
      assert.equal(bundle.status, 200, 'the Job bundle remains readable after its first Trial is scored');
      await bundle.arrayBuffer();
      uploadOutage = { runId: command.input.runIds[1], offline: true, digests: [] };
      const progressGate = Promise.withResolvers();
      stalledProgress = { messageId: command.messageId, arrived: false, promise: progressGate.promise, release: progressGate.resolve };
      await writeFile(release, 'continue');
      await waitFor(async () => stalledProgress.arrived && uploadOutage.digests.length >= 2 &&
        await readFile(join(spool.workspace(command.messageId), 'finished'), 'utf8').catch(() => '') === 'succeeded',
      'the client must retry the completed Trial while progress is still blocked');
      assert.equal(await benchmark.workHarbor(context), false, 'an upload outage must not trigger a recovery Job');
      uploadOutage.offline = false;
    }
    const report = await waitFor(async () => {
      while (await benchmark.work('default')) {}
      while (await benchmark.workAdditional(context)) {}
      const result = await readReport();
      return result.status === 'completed' && result;
    }, 'Harbor report did not complete');
    assert.equal(report.metrics.primary.key, 'reward');
    assert.equal(report.metrics.primary.value, 1 / count);
    assert.equal(report.outcomes.pass, 1);
    assert.equal(report.outcomes.fail, count - 1);
    for (const item of report.cases.filter(item => item.outcome === 'fail')) {
      assert.equal(item.score, 0);
      assert.equal(item.agentIssue, 'tool_timeout');
    }
    for (const item of report.cases) {
      assert.equal(item.execution.traceId, traces.get('harbor-trace-' + item.execution.runId));
      assert.equal(item.instruction, asset.cases.find(row => row.id === item.caseId).input);
    }
    const overview = await (await fetch(config.url + '/v1/projects/default/evaluation/experiments/' + experiment.id + '/report')).json();
    const additional = overview.results.filter(item => item.evaluator.key !== 'harbor');
    assert.equal(additional.length, count * 3);
    assert.equal(additional.filter(item => item.status === 'scored' && item.score === 77).length, count);
    assert.equal(additional.filter(item => item.reason === 'BENCHMARK_ADDITIONAL_EVALUATION_FAILED').length, count);
    assert.equal(additional.filter(item => item.evaluator.key === customRef.key && item.score === 61).length, count);
    const scored = report.cases.find(item => item.outcome === 'pass');
    const caseDetail = await (await fetch(config.url + '/v1/projects/default/evaluation/benchmark/experiments/' + experiment.id +
      '?' + new URLSearchParams({ caseId: scored.caseId, pageSize: '1' }))).json();
    assert.deepEqual(caseDetail.cases, [scored], 'the detail route reads the same frozen instruction, score and artifact references');
    const verifier = scored.evidenceArtifacts.find(item => item.name === 'verifier.zip');
    assert(verifier);
    const evidence = await fetch(config.url + '/v1/projects/default/evaluation/benchmark/evaluations/' +
      scored.evaluation.evaluationId + '/artifacts/' + verifier.artifactId + '/content');
    assert.equal(evidence.status, 200);
    assert.equal(evidence.headers.get('content-type'), 'application/zip');
    if (count === 2) {
      assert(stalledProgress.arrived, 'the report completed with a progress receipt still blocked');
      const second = report.cases.find(row => row.execution.runId === command.input.runIds[1]);
      assert.equal(typeof second.scoringStartedAt, 'number', 'the result preserves the verifier start while progress is blocked');
      assert(second.scoringStartedAt >= second.timing.startedAt);
      const records = createBenchmarkRecords(replica);
      const locator = await records.lookup(context.projectId, 'execution', command.messageId);
      await waitFor(async () => (await records.getCase(locator)).harborJob.finish === 'succeeded',
        'the Job result must be acknowledged while progress is still blocked');
      stalledProgress.release();
      stalledProgress = undefined;
      assert.deepEqual(commands.filter(item => item.input.kind === 'harbor-job').map(item => item.input.runIds.length), [1, 2]);
      assert.deepEqual((await readFile(runs, 'utf8')).trim().split('\n'), ['1', '2']);
      const executions = (await readFile(executed, 'utf8')).trim().split('\n');
      for (const id of command.input.runIds) assert.equal(executions.filter(runId => runId === id).length, 1);
      assert.deepEqual(report.cases.map(item => item.execution.runId).sort(), [...command.input.runIds].sort());
      assert(uploadOutage.digests.length >= 3);
      assert.equal(new Set(uploadOutage.digests).size, 1, 'all retries upload the same frozen Trial packet');
      t.diagnostic(`503 recovery: ${uploadOutage.digests.length} uploads for one Trial; both Cases executed once`);
      uploadOutage = undefined;
      const retry = report.cases.find(item => item.outcome === 'fail');
      retriedCase = { experimentId: experiment.id, caseId: retry.caseId, runId: retry.execution.runId };
    }
  }
  assert(droppedCaseReceipt);
  assert.equal(httpCompletions, 1);
  const retryPath = '/v1/projects/default/evaluation/experiments/' + retriedCase.experimentId + '/cases/' + retriedCase.caseId + '/retry';
  const retry = () => fetch(config.url + retryPath, { method: 'POST', headers: { 'Idempotency-Key': 'repeat-one-case' } });
  const retryAcceptance = await retry();
  assert.equal(retryAcceptance.status, 202);
  const accepted = await retryAcceptance.json();
  assert.deepEqual(await (await retry()).json(), accepted);
  const siblingId = asset.cases.find(caseData => caseData.id !== retriedCase.caseId).id;
  const siblingRetry = await fetch(config.url + '/v1/projects/default/evaluation/experiments/' +
    retriedCase.experimentId + '/cases/' + siblingId + '/retry',
  { method: 'POST', headers: { 'Idempotency-Key': 'retry-settled-sibling' } });
  assert.equal(siblingRetry.status, 202, 'a settled Case can rerun while another Case in the experiment is queued');
  await waitFor(async () => {
    while (await benchmark.work('default')) {}
    while (await benchmark.workAdditional(context)) {}
    const report = await benchmark.report(context, retriedCase.experimentId, {});
    const row = report.cases.find(item => item.caseId === retriedCase.caseId);
    return row.execution.runId !== retriedCase.runId && row.outcome === 'pass' && report.progress.total === 2 && report.status === 'completed';
  }, 'Rerun of one Case did not update the original experiment');
  const copyPrep = await benchmark.prepare(context, { requestId: 'copy-prepare', sourceExperimentId });
  const copy = await benchmark.copy(context, sourceExperimentId,
    { taskId: copyPrep.taskId, contextDigest: copyPrep.contextDigest }, 'copy-with-frozen-evaluators');
  await waitFor(async () => {
    while (await benchmark.work('default')) {}
    while (await benchmark.workAdditional(context)) {}
    const overview = await benchmark.overview(context, copy.id);
    return overview.job.state === 'completed' && overview.results.some(item => item.evaluator.key === customRef.key && item.score === 61);
  }, 'Copy did not reuse the frozen custom evaluator');
  assert.equal(await readFile(runs, 'utf8'), '1\n2\n1\n1\n1\n');
  assert.equal(judged.size, 12);
  assert.equal(customJudges.length, 6);
  assert.equal(customResolutions, 2, 'retries and copies must reuse the evaluator configuration frozen at experiment creation');
  assert([...judged.values()].every(count => count === 1));

  const experimentUrl = config.url + '/v1/projects/default/evaluation/experiments';
  const sourceUrl = experimentUrl + '/' + sourceExperimentId;
  const jsonRequest = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const renamed = await fetch(sourceUrl, jsonRequest('PATCH', { name: 'Harbor renamed' }));
  assert.equal(renamed.status, 200);
  assert.equal((await benchmark.overview(context, sourceExperimentId)).experiment.name, 'Harbor renamed');
  const original = await benchmark.report(context, sourceExperimentId, {});
  const originalCase = original.cases[0];
  const reportBeforeRetry = await benchmark.overview(context, sourceExperimentId);
  const traceResult = reportBeforeRetry.results.find(result => result.evaluator.key === firstRef.key);
  const otherResults = reportBeforeRetry.results.filter(result => result.id !== traceResult.id && result.evaluator.key !== 'harbor');
  const commentsUrl = sourceUrl + '/comments';
  for (const scope of [{}, { caseId: originalCase.caseId }, { resultId: traceResult.id }]) {
    const created = await fetch(commentsUrl, jsonRequest('POST', { ...scope, body: 'Harbor feedback' }));
    assert.equal(created.status, 201);
    const comment = await created.json();
    const comments = await (await fetch(commentsUrl + '?' + new URLSearchParams(scope))).json();
    assert.deepEqual(comments.items.map(item => item.id), [comment.id]);
  }
  const adjusted = await fetch(sourceUrl + '/results/' + traceResult.id, jsonRequest('PATCH', { humanScore: 80, humanReason: 'Review' }));
  assert.equal(adjusted.status, 200);
  assert.equal((await benchmark.listExperiments(context, [sourceExperimentId]))[0].listSummary.overallScore, 80.3);
  const diagnosis = await readDiagnosis(context, sourceExperimentId, originalCase.caseId);
  assert(diagnosis.results.some(result => result.id === originalCase.evaluation.evaluationId));
  assert.equal(diagnosis.results.find(result => result.id === traceResult.id).humanScore, 80);
  const supportedRetry = (resultId, key) => fetch(sourceUrl + '/results/' + resultId + '/retry', { method: 'POST', headers: { 'Idempotency-Key': key } });
  const supplemental = await supportedRetry(traceResult.id, 'retry-one-extra');
  assert.equal(supplemental.status, 202);
  assert.deepEqual(await (await supportedRetry(traceResult.id, 'retry-one-extra')).json(), await supplemental.json());
  while (await benchmark.workAdditional(context)) {}
  const reportAfterRetry = await benchmark.overview(context, sourceExperimentId);
  assert.deepEqual(reportAfterRetry.results.find(result => result.id === traceResult.id), traceResult);
  assert.deepEqual(reportAfterRetry.results.filter(result => result.id !== traceResult.id && result.evaluator.key !== 'harbor'), otherResults);
  const official = await supportedRetry(originalCase.evaluation.evaluationId, 'retry-successful-official');
  assert.equal(official.status, 202);
  while (await benchmark.work('default')) {}
  const regraded = (await benchmark.report(context, sourceExperimentId, {})).cases[0];
  assert.equal(regraded.execution.runId, originalCase.execution.runId);
  assert.notEqual(regraded.evaluation.evaluationId, originalCase.evaluation.evaluationId);
  assert.equal(regraded.score, 100);
  assert.equal((await fetch(experimentUrl + '/' + copy.id, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(experimentUrl + '/' + copy.id + '/report')).status, 404);

  const removeCase = (experimentId, caseId) => fetch(experimentUrl + '/' + experimentId + '/cases/' + caseId, { method: 'DELETE' });
  const remainingId = asset.cases.find(row => row.id !== retriedCase.caseId).id;
  const beforeDelete = await benchmark.report(context, retriedCase.experimentId, {});
  const removed = await removeCase(retriedCase.experimentId, retriedCase.caseId);
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { deleted: true, experimentDeleted: false });
  assert.deepEqual(await (await removeCase(retriedCase.experimentId, retriedCase.caseId)).json(), { deleted: true, experimentDeleted: false });
  const afterDelete = await benchmark.report(context, retriedCase.experimentId, {});
  assert.deepEqual(afterDelete.cases, beforeDelete.cases.filter(row => row.caseId === remainingId));
  assert.equal(afterDelete.progress.total, 1);
  assert.equal(afterDelete.pagination.total, 1);
  assert((await benchmark.overview(context, retriedCase.experimentId)).results.every(row => row.caseId === remainingId));
  assert.equal((await retry()).status, 409, 'a deleted Case cannot be scheduled again');
  assert.equal((await removeCase(retriedCase.experimentId, 'missing-case')).status, 404);
  assert.deepEqual(await (await removeCase(retriedCase.experimentId, remainingId)).json(), { deleted: true, experimentDeleted: true });
  assert.deepEqual(await (await removeCase(retriedCase.experimentId, remainingId)).json(), { deleted: true, experimentDeleted: true });
  assert.equal((await fetch(experimentUrl + '/' + retriedCase.experimentId + '/report')).status, 404);
  const listed = await (await fetch(experimentUrl + '?offset=0&limit=20')).json();
  assert(!listed.items.some(row => row.id === retriedCase.experimentId));
  assert.equal(listed.total, listed.items.length, 'deleted experiments do not affect the paged list count');
  assert.equal((await benchmark.dataset(context)).cases.length, 2);

  await writeFile(holdMultiCaseJob, 'hold');
  const selection = { clientId, platform: 'opencode', agent: 'build', model: 'fixture/model',
    timeoutSeconds: 12, concurrency: 2, caseIds: asset.cases.map(row => row.id) };
  const prep = await benchmark.prepare(context, { ...selection, requestId: 'prepare-removal', datasetId: asset.id, mode: 'trigger' });
  const active = await benchmark.create(context, { name: 'Stop and delete one Case', plan: {
    ...selection, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
    dataset: { id: asset.id, revision: asset.revision, digest: asset.digest },
    environment: { taskId: prep.taskId, contextDigest: prep.contextDigest },
  } }, 'remove-during-job');
  const activeJob = await benchmark.start(context, active.id, 'start-removal');
  const oldCommand = await waitFor(async () => {
    const command = commands.find(command => command.input.jobId === activeJob.id);
    const report = await benchmark.report(context, active.id, {});
    return report.cases.every(row => row.runStatus === 'running_agent') && command;
  }, 'the shared Job was not running before removal');
  assert.deepEqual(await (await removeCase(active.id, selection.caseIds[0])).json(), { deleted: true, experimentDeleted: false });
  assert.equal(await benchmark.stopHarborJob(context, clientId, oldCommand), true, 'the old device command is cancelled');
  await waitFor(async () => {
    while (await benchmark.work('default')) {}
    const report = await benchmark.report(context, active.id, {});
    return report.status === 'completed' && report.cases[0]?.outcome === 'pass';
  }, 'the remaining Case did not resume after stopping its original Harbor Job');
  const resumed = await benchmark.report(context, active.id, {});
  assert.equal(resumed.progress.total, 1);
  assert.deepEqual(resumed.cases.map(row => row.caseId), [selection.caseIds[1]]);
  assert(!oldCommand.input.runIds.includes(resumed.cases[0].execution.runId));
  await writeFile(metricsOnly, 'only metrics');
  traceUploadFailure = 422;
  const oneCase = { ...selection, caseIds: [selection.caseIds[0]] };
  const metricPrep = await benchmark.prepare(context, { ...oneCase, requestId: 'metrics-prepare', datasetId: asset.id, mode: 'trigger' });
  const metricExperiment = await benchmark.create(context, { name: 'Harbor metrics only', plan: {
    ...oneCase, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
    dataset: { id: asset.id, revision: asset.revision, digest: asset.digest },
    environment: { taskId: metricPrep.taskId, contextDigest: metricPrep.contextDigest },
  } }, 'metrics-only-job');
  await benchmark.start(context, metricExperiment.id, 'start-metrics');
  const metricReport = await waitFor(async () => {
    while (await benchmark.work('default')) {}
    const report = await benchmark.report(context, metricExperiment.id, {});
    return report.status === 'completed' && report.cases[0]?.traceStatus === 'upload_failed' && report;
  }, 'custom-metric result did not finish');
  assert.equal(metricReport.cases[0].score, null);
  assert.equal(metricReport.cases[0].runStatus, 'evaluated');
  assert.deepEqual(metricReport.cases[0].nativeMetrics, { quality: 0.8 });
  assert.equal(metricReport.cases[0].traceStatus, 'upload_failed');
  assert.equal(metricReport.cases[0].execution.traceId, null);
  const { startedAt, stageStartedAt, finishedAt } = metricReport.cases[0].timing;
  const metricRunId = metricReport.cases[0].execution.runId;
  const metricCompletion = caseFrames.find(frame => frame.result.runId === metricRunId).result.completion;
  assert.equal(startedAt, metricCompletion.runFacts.harborTrialStartedAt);
  assert(startedAt <= stageStartedAt && stageStartedAt <= finishedAt);

  // Simulate a recoverable OTLP outage that outlives the initial supplemental scoring wait.
  await rm(metricsOnly);
  traceUploadFailure = 503;
  const previousFailures = failedTraceUploads;
  const delayedPrep = await benchmark.prepare(context, { ...oneCase, requestId: 'deferred-trace-prepare', datasetId: asset.id, mode: 'trigger' });
  const deferred = await benchmark.create(context, { name: 'Harbor deferred Trace', plan: {
    ...oneCase, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor', additionalEvaluators: [firstRef],
    dataset: { id: asset.id, revision: asset.revision, digest: asset.digest },
    environment: { taskId: delayedPrep.taskId, contextDigest: delayedPrep.contextDigest },
  } }, 'deferred-trace-job');
  await benchmark.start(context, deferred.id, 'start-deferred-trace');
  const waiting = await waitFor(async () => {
    while (await benchmark.work('default')) {}
    const report = await benchmark.report(context, deferred.id, {});
    return failedTraceUploads > previousFailures && report.cases[0]?.score === 100 && report;
  }, 'official results did not finish during the Trace outage');
  const delayedCase = waiting.cases[0];
  assert.equal(waiting.traceLinksPending, true);
  assert.equal(delayedCase.traceStatus, 'queued');
  assert.equal(delayedCase.execution.traceId, null);
  const delayedLocator = await records.lookup(context.projectId, 'execution', delayedCase.execution.runId);
  await waitFor(async () => {
    const row = await records.getCase(delayedLocator);
    return row.harborJob?.finish === 'succeeded' && await readdir(spool.workspace(delayedLocator.id))
      .then(() => false, error => error.code === 'ENOENT');
  }, 'the command did not settle and clean up while the Trace was queued');
  await records.changeCase(delayedLocator, (row, at) => {
    row.additionalEvaluation.traceDeadline = at - 1;
    row.availableAt = at - 1;
  });
  assert.equal(await benchmark.workAdditional(context), true);
  assert.equal((await benchmark.overview(context, deferred.id)).results.find(item => item.evaluator.key === firstRef.key).status, 'unscored');

  traceStop.abort();
  await traceDone;
  traceStop = new AbortController();
  traceUploadFailure = undefined;
  const restartedRunner = await createHarborJobRunner(runnerConfig, config);
  traceDone = restartedRunner.deliverTraces(AbortSignal.any([traceStop.signal, stop.signal]));
  const restored = await waitFor(async () => {
    while (await benchmark.workAdditional(context)) {}
    const report = await benchmark.overview(context, deferred.id);
    return report.results.some(result => result.evaluator.key === firstRef.key && result.score === 77) && report;
  }, 'the persisted Trace did not arrive and restore supplemental scoring after restart');
  assert.equal(restored.traceLinksPending, undefined);
  const restoredCase = (await benchmark.report(context, deferred.id, {})).cases[0];
  assert.equal(restoredCase.execution.traceId, traces.get('harbor-trace-' + delayedCase.execution.runId));
  assert.equal(restoredCase.evaluation.evaluationId, delayedCase.evaluation.evaluationId);
  assert.equal(restoredCase.score, 100);

  // Hold the first reconnect ACK until cancellation is committed on the platform.
  const cancelPrep = await benchmark.prepare(context, { ...selection, requestId: 'reconnect-cancel-prepare', datasetId: asset.id, mode: 'trigger' });
  const cancelExperiment = await benchmark.create(context, { name: 'Cancel during reconnect', plan: {
    ...selection, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
    dataset: { id: asset.id, revision: asset.revision, digest: asset.digest },
    environment: { taskId: cancelPrep.taskId, contextDigest: cancelPrep.contextDigest },
  } }, 'reconnect-cancel-job');
  const cancelledJob = await benchmark.start(context, cancelExperiment.id, 'start-reconnect-cancel');
  const toCancel = await waitFor(async () => {
    const command = commands.find(item => item.input.jobId === cancelledJob.id);
    if (!command) return;
    const locator = await records.lookup(context.projectId, 'execution', command.messageId);
    return (await records.getCase(locator)).harborJob.progress && command;
  }, 'the Job did not start before testing cancellation during reconnect');
  const gate = Promise.withResolvers();
  reconnectGate = { messageId: toCancel.messageId, promise: gate.promise };
  try {
    deviceWire.destroy();
    const deleted = await fetch(experimentUrl + '/' + cancelExperiment.id, { method: 'DELETE' });
    assert.deepEqual(await deleted.json(), { deleted: true, cancellationPending: true });
    const pending = await createManagedExperimentRecords(database).listPending(context, { limit: 50 });
    assert(pending.items.some(item => item.experimentId === cancelExperiment.id));
  } finally {
    gate.resolve();
  }
  await waitFor(async () => {
    const locator = await records.lookup(context.projectId, 'execution', toCancel.messageId);
    return (await records.getCase(locator)).harborJob?.stopConfirmed;
  }, 'the reconnected device discarded the job without confirming cancellation');
  assert.equal((await createManagedExperimentRecords(database).listPending(context, { limit: 50 })).items
    .some(item => item.experimentId === cancelExperiment.id), false);
  traces.set('legacy-history-fixture', oldTraceId);
  await benchmark.retryHarborResult(context, historicalId, legacyExtra.id, 'retry-frozen-historical-evaluator');
  assert.equal(await benchmark.workAdditional(context), true);
  const replayedHistory = await benchmark.overview(context, historicalId);
  assert.equal(replayedHistory.results.find(result => result.evaluator.key === customRef.key).score, 61,
    'historical re-scoring uses the migrated definition');
  stop.abort();
  await Promise.all([workerDone, traceDone]);

  // The preceding scenarios used legacy READY. Negotiate both lanes on one new client connection.
  const parallelChannel = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), token, config.projectId,
    [{ type: 'benchmark.execute', version: '1', inventory: { harborJob: true, harborPreparation: true } }]);
  const parallelStop = new AbortController();
  const checks = [];
  const allowChecks = Promise.withResolvers();
  const parallelSpool = await openDeviceCommandSpool(state, 'parallel-commands');
  const parallelHandler = createBenchmarkCommandHandler(spool, parallelChannel, config, undefined, restartedRunner,
    async (_input, signal) => {
      checks.push(signal);
      await allowChecks.promise;
      signal.throwIfAborted();
      return { kind: 'harbor-prepare' };
    });
  const parallelWorker = createDeviceCommandWorker(parallelSpool, parallelChannel, [parallelHandler]);
  const errors = [];
  assert.equal(await parallelChannel.supportsCommandLanes(parallelStop.signal), true);
  async function poll(next) {
    while (!parallelStop.signal.aborted) {
      try { await next(); }
      catch (error) {
        if (parallelStop.signal.aborted) return;
        // A lost connection fails an outstanding pull. Active commands reconnect through their ACKs.
        if (error.message !== 'DEVICE_WEBSOCKET_DISCONNECTED') throw error;
      }
    }
  }
  const dispatch = Promise.all([
    poll(() => parallelWorker.work(parallelStop.signal, 'standard')),
    poll(() => parallelWorker.workHarbor(parallelStop.signal, error => { errors.push(error); return true; })),
  ]);
  dispatch.catch(() => undefined);
  try {
    const jobs = [];
    for (const name of ['parallel-a', 'parallel-b']) {
      const ready = await benchmark.prepare(context, { ...selection, requestId: 'prepare-' + name, datasetId: asset.id, mode: 'trigger' });
      const experiment = await benchmark.create(context, { name, plan: { ...selection, mode: 'benchmark',
        dataset: { id: asset.id, revision: asset.revision, digest: asset.digest }, adapterKey: 'harbor', evaluatorKey: 'harbor',
        environment: { taskId: ready.taskId, contextDigest: ready.contextDigest } } }, name);
      jobs.push({ experiment, job: await benchmark.start(context, experiment.id, name) });
    }
    const active = await waitFor(async () => {
      const offered = jobs.map(({ job }) => commands.find(command => command.input.jobId === job.id));
      if (offered.some(command => !command)) return;
      const rows = await Promise.all(offered.map(async command => records.getCase(
        await records.lookup(context.projectId, 'execution', command.messageId))));
      if (rows.every(row => row.harborJob.progress && !row.harborJob.finish)) return offered;
    }, 'two Harbor Jobs did not start on the same device');
    assert.notEqual(active[0].messageId, active[1].messageId);
    reconnectGate = undefined;
    deviceWire.destroy();
    await waitFor(() => active.every(command => (acknowledgements.get(command.messageId) ?? 0) >= 2),
      'both active Jobs must reattach on reconnect');

    const requests = await Promise.all(['parallel-check-a', 'parallel-check-b'].map(requestId =>
      withPreparation.prepare(context, { ...selection, requestId, datasetId: asset.id, mode: 'trigger' })));
    assert.deepEqual(requests.map(request => request.phase), ['queued', 'queued']);
    await waitFor(() => checks.length === 2, 'two environment checks did not start while both Jobs were running');
    const status = () => Promise.all(requests.map(request => withPreparation.preparation(context, request.taskId)));
    assert.deepEqual((await status()).map(request => request.phase), ['checking', 'checking']);
    allowChecks.resolve();
    await waitFor(async () => (await status()).every(request => request.state === 'ready'),
      'the two environment checks did not finish while the Jobs were held');
    assert((await Promise.all(jobs.map(({ experiment }) => benchmark.report(context, experiment.id, {}))))
      .every(report => report.cases.every(row => row.runStatus === 'running_agent')));

    await benchmark.cancel(context, jobs[0].experiment.id);
    await waitFor(async () => {
      const locator = await records.lookup(context.projectId, 'execution', active[0].messageId);
      return (await records.getCase(locator)).harborJob.stopConfirmed;
    }, 'the selected Job did not confirm cancellation');
    assert((await benchmark.report(context, jobs[1].experiment.id, {})).cases.every(row => row.runStatus === 'running_agent'));
    stalledUpload = { runId: active[1].input.runIds[0], ...Promise.withResolvers(), arrived: false };
    await rm(holdMultiCaseJob);
    try {
      await waitFor(async () => {
        while (await benchmark.work('default')) {}
        const report = await benchmark.report(context, jobs[1].experiment.id, {});
        return stalledUpload.arrived &&
          report.cases.some(row => row.execution.runId === active[1].input.runIds[1] && row.runStatus === 'evaluated');
      }, 'the second Case did not finish while the first Case upload was stalled');
    } finally {
      stalledUpload.resolve();
    }
    await waitFor(async () => {
      while (await benchmark.work('default')) {}
      const report = await benchmark.report(context, jobs[1].experiment.id, {});
      return report.status === 'completed' && report.cases.every(row => row.runStatus === 'evaluated');
    }, 'the other Job did not complete independently after the cancellation');
    assert.deepEqual(errors, []);
  } finally {
    allowChecks.resolve();
    parallelStop.abort();
    parallelChannel.close();
    await Promise.all([dispatch, parallelWorker.waitForIdle()]);
  }
});

test('Harbor reliability experiments expand slots, bundle deduplicated tasks, verify reliability/agent archives, filter, retry single slot, and reject delete', { timeout: 45_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'harbor-reliability-ST-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'tasks');
  for (const id of ['task-a', 'task-b']) {
    const task = join(source, id);
    await mkdir(task, { recursive: true });
    const agentTimeout = id === 'task-a' ? '[agent]\ntimeout_sec = 3000\n' : '';
    await writeFile(join(task, 'task.toml'), 'version = "1.0"\n' + agentTimeout + '[verifier]\ntimeout_sec = 3000\n');
    await writeFile(join(task, 'instruction.md'), 'Solve ' + id);
  }
  const store = join(directory, 'store');
  const catalogPath = join(directory, 'imports.json');
  await writeFile(catalogPath, JSON.stringify([{ id: 'rel-local', source: 'tasks', autoImport: true }]));
  const context = { workspaceId: 'default', projectId: 'default', principalId: 'owner', requestId: 'harbor-reliability-st' };
  const sqlite = join(directory, 'sqlite.db');
  const migrations = readSchemaPlan(decodeURIComponent(new URL('../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/', import.meta.url).pathname));
  await migrateSqlite(sqlite, migrations);
  const database = createSqliteRunner(sqlite, migrations);
  t.after(() => database.close());

  const importCatalog = createHarborImportCatalog(
    createHarborImportRecords(database),
    createHarborImports({ configPath: catalogPath, store, parseManifest: parseBenchmarkManifest }),
    error => { throw error; },
  );
  while (await importCatalog.work(context)) {}
  const artifacts = createFilesystemArtifactStore(join(directory, 'artifacts'));
  const harbor = createHarborBenchmark(store, artifacts, 'python3');
  const relCatalog = await harbor.reliabilityCatalog();
  assert.ok(relCatalog.classes.some(c => c.key === 'FAULT'));

  const records = createBenchmarkRecords(database);
  const clientId = 'rel-device';
  const benchmark = createNativeBenchmark({
    records,
    artifacts,
    importedManifests: importCatalog.list,
    signingKey: 'harbor-reliability-test-signing-key-32b',
    harbor,
    harborPreflight: true,
    devices: {
      async listRegistered() {
        return [{
          id: clientId, name: 'Rel Device', hostname: 'host', status: 'online',
          platforms: [{ id: 'opencode', models: ['fixture/model'], evaluationAgents: [{ id: 'build', label: 'build', models: [] }] }],
        }];
      },
    },
  });

  const api = createBenchmarkController(benchmark, async () => context, undefined, benchmark);
  const experimentApi = createExperimentController({}, async () => context,
    createExperimentCatalog({ list: async () => [] }, benchmark, createExperimentListIndex(database, true)), benchmark);
  const upload = createArtifactUploadController(artifacts, benchmarkArtifactAdmissions(benchmark.artifactUpload), 4 * 1024 ** 2);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (await api(req, res, url, context.requestId) ||
          await experimentApi(req, res, url, context.requestId) ||
          await upload(req, res, url, context.requestId)) return;
      res.writeHead(404).end();
    } catch (error) {
      res.writeHead(error.definition ? httpStatusForError(error.definition.category) : 500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ code: error.definition?.code ?? 'TEST_ERROR' }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1/projects/default/evaluation';

  const catRes = await fetch(baseUrl + '/benchmark/reliability/catalog');
  assert.equal(catRes.status, 200);
  assert.equal((await catRes.json()).version, relCatalog.version);

  await benchmark.deviceSocket.register(context, clientId, true, true);
  const dataset = await benchmark.dataset(context);
  const selection = {
    clientId, platform: 'opencode', agent: 'build', model: 'fixture/model',
    timeoutSeconds: 3000, concurrency: 2, caseIds: dataset.cases.map(c => c.id),
    reliability: { classes: ['FAULT'], conditions: ['tool-timeout'] },
  };

  async function completePrep(input) {
    const prep = await benchmark.prepare(context, input);
    assert.equal(prep.state, 'checking');
    const cmd = await benchmark.deviceSocket.claim(context, clientId, true, true, 'harbor');
    assert.equal(cmd.input.kind, 'harbor-prepare');
    assert.deepEqual(cmd.input.reliability, { catalogVersion: relCatalog.version });
    await benchmark.deviceSocket.acknowledge(context, clientId, cmd.messageId, { attempt: cmd.attempt, receivedDigest: cmd.payload.digest });
    await benchmark.completeHarborPreparation(context, clientId, cmd.messageId, cmd.attempt, {
      kind: 'harbor-prepare', reliability: { protocol: 'harbor-reliability/v1', catalogVersion: relCatalog.version },
    });
    return { taskId: prep.taskId, contextDigest: prep.contextDigest };
  }

  // An answer budget below the SWE task declaration is rejected; verification is budgeted separately.
  const shortEnv = await completePrep({
    ...selection, timeoutSeconds: 2999, requestId: 'rel-prep-short',
    datasetId: dataset.id, datasetRevision: dataset.revision, datasetDigest: dataset.digest, mode: 'trigger',
  });
  await assert.rejects(() => benchmark.create(context, {
    name: 'Short timeout rel',
    plan: {
      ...selection, timeoutSeconds: 2999, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      environment: shortEnv,
    },
  }, 'rel-short-k'), error => error.definition?.code === 'RELIABILITY_TIMEOUT_TOO_SHORT');

  const noTimeout = dataset.cases.find(item => item.externalCaseId === 'task-b') ?? dataset.cases[1];
  const manual = { ...selection, caseIds: [noTimeout.id], timeoutSeconds: 600 };
  const manualEnv = await completePrep({
    ...manual, requestId: 'rel-prep-manual',
    datasetId: dataset.id, datasetRevision: dataset.revision, datasetDigest: dataset.digest, mode: 'trigger',
  });
  const manualExperiment = await benchmark.create(context, {
    name: 'Manual answer budget',
    plan: {
      ...manual, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, environment: manualEnv,
    },
  }, 'rel-manual-k');
  assert.equal(manualExperiment.plan.timeoutSeconds, 600);

  const validEnv = await completePrep({
    ...selection, requestId: 'rel-prep-valid',
    datasetId: dataset.id, datasetRevision: dataset.revision, datasetDigest: dataset.digest, mode: 'trigger',
  });
  const created = await benchmark.create(context, {
    name: 'Harbor Reliability ST',
    plan: {
      ...selection, mode: 'benchmark', adapterKey: 'harbor', evaluatorKey: 'harbor',
      dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
      environment: validEnv,
    },
  }, 'rel-create-k');
  assert.equal((await benchmark.listExperiments(context, [created.id]))[0].listSummary?.caseCount, 6);

  await benchmark.start(context, created.id, 'rel-start-k');
  const jobCmd = await benchmark.deviceSocket.claim(context, clientId, true, false, 'harbor');
  assert.equal(jobCmd.input.kind, 'harbor-job');
  assert.equal(jobCmd.input.reliability, true);
  assert.equal(jobCmd.input.runIds.length, 6);
  await benchmark.deviceSocket.acknowledge(context, clientId, jobCmd.messageId, { attempt: jobCmd.attempt, receivedDigest: jobCmd.payload.digest });

  const bundleRes = await fetch(
    baseUrl + '/benchmark/artifacts/' + jobCmd.messageId + '/content?view=harbor-job-tasks',
    { headers: { Authorization: 'Bearer ' + jobCmd.input.callbackToken } },
  );
  assert.equal(bundleRes.status, 200);
  const bundleZip = join(directory, 'job.zip');
  await writeFile(bundleZip, Buffer.from(await bundleRes.arrayBuffer()));
  const { stdout: planJson } = await promisify(execFile)('python3', ['-B', '-c', `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as zf:
    plan = json.loads(zf.read('plan.json'))
print(json.dumps({'bundleLayout': plan.get('bundleLayout'), 'cases': plan['cases']}))
`, bundleZip]);
  const bundlePlan = JSON.parse(planJson);
  assert.equal(bundlePlan.bundleLayout, 'dedup');
  assert.equal(bundlePlan.cases.length, 6);
  assert.ok(bundlePlan.cases.every(c => c.reliability && c.reliability.catalogVersion === relCatalog.version));

  for (const trialReq of bundlePlan.cases) {
    const cond = trialReq.reliability.condition;
    const reward = cond === 'tool-timeout' && trialReq.taskId === 'task-b' ? 0 : 1;
    const evidence = {
      contract: 'agent-hook/v1',
      condition: cond,
      strict: true,
      decided: cond === 'normal' ? 0 : 1,
      applied: cond === 'normal' ? 0 : 1,
      modelFeedbackConfirmed: cond === 'normal' ? 0 : 1,
      providerErrors: 0,
      failedChecks: [],
      tools: ['shell'],
      complete: true,
      agentSeconds: 15,
    };
    const message = 'Tool timed out';
    const feedback = sha256(message);
    const identity = { tool: 'shell', call_id: 'call-1' };
    const applied = { intervention_id: 'decision-1', feedback_sha256: feedback };
    const rules = cond === 'normal' ? [] : [{ method: cond, targets: [], probability: 1, max_injections: 1, seed: 0 }];
    const summaryJson = { ...evidence, rules };
    const events = [
      { hook: 'bridge.ready', payload: { pid: 100 } },
      { hook: 'tool.before', ...identity },
      ...(cond === 'normal' ? [] : [
        { hook: 'intervention.decided', ...identity, decision: { method: cond, action: 'error', message, intervention_id: 'decision-1' } },
        { hook: 'host.applied', ...identity, payload: applied },
        { hook: 'model.feedback', ...identity, payload: { feedback_sha256: feedback } },
      ]),
    ];
    const hooksLine = events.map((event, index) => JSON.stringify({ ...event, contract: 'agent-hook/v1',
      run_id: 'trial-' + trialReq.runId, sequence: index + 1 })).join('\n') + '\n';
    const packet = {
      runId: trialReq.runId,
      result: {
        id: 'trial-' + trialReq.runId,
        task_name: trialReq.taskId,
        finished_at: '2026-12-01T00:01:00Z',
        agent_execution: { finished_at: '2026-12-01T00:00:50Z' },
        agent_info: { name: 'reliable-opencode-mounted', version: '2.2.0' },
        config: {
          agent: {
            import_path: 'reliability.agents:ReliableOpenCodeMounted',
            model_name: trialReq.model,
            kwargs: { native_agent: 'build', reliability_condition: cond },
          },
        },
        verifier_result: { rewards: { reward } },
      },
      evidence: { 'test-stdout.txt': Buffer.from('ok').toString('base64') },
      reliabilityEvidence: evidence,
      reliabilityFiles: {
        'hooks.jsonl': Buffer.from(hooksLine).toString('base64'),
        'summary.json': Buffer.from(JSON.stringify(summaryJson)).toString('base64'),
      },
      agentFiles: {
        'opencode.txt': Buffer.from('{"type":"text"}\n').toString('base64'),
        'opencode-server.log': Buffer.from('server started\n').toString('base64'),
      },
    };
    const bytes = Buffer.from(JSON.stringify(packet));
    const digest = 'sha256:' + sha256(bytes);
    const upRes = await fetch(baseUrl.replace(/\/evaluation$/, '/artifacts'), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + jobCmd.input.callbackToken,
        'Content-Type': 'application/json',
        'X-Artifact-Purpose': 'benchmark.execution',
        'X-Artifact-Resource': trialReq.runId,
        'X-Artifact-Name': 'harbor-trial.json',
        'X-Artifact-Sha256': digest,
      },
      body: bytes,
    });
    assert.equal(upRes.status, 201);
    const receipt = await upRes.json();
    await benchmark.completeHarborCase(context, clientId, jobCmd.messageId, jobCmd.attempt, {
      kind: 'harbor-case',
      runId: trialReq.runId,
      completion: {
        kind: 'execution', status: 'succeeded',
        artifacts: [{ artifactId: receipt.artifactId, name: 'harbor-trial.json', sha256: receipt.sha256 }],
        runFacts: {}, cleanup: {},
      },
    });
  }
  await benchmark.completeHarborJob(context, clientId, jobCmd.messageId, jobCmd.attempt, { kind: 'harbor-job', status: 'succeeded' });
  while (await benchmark.work('default')) {}

  const reportRes = await fetch(baseUrl + '/benchmark/experiments/' + created.id);
  assert.equal(reportRes.status, 200);
  const report = await reportRes.json();
  assert.equal(report.status, 'completed');
  assert.equal(report.progress.total, 6);
  assert.equal(report.cases.length, 6);
  assert.ok(report.reliability);
  assert.equal(report.reliability.consistency.OUTC.value, 1);
  assert.equal(report.reliability.robustness.FAULT.value, 0.5);
  assert.equal(report.cases[0].canDelete, false);
  const relZip = report.cases[0].evidenceArtifacts.find(a => a.kind === 'reliability' && a.name === 'reliability.zip');
  const agentZip = report.cases[0].evidenceArtifacts.find(a => a.kind === 'agent' && a.name === 'agent.zip');
  assert.ok(relZip && agentZip);
  const relDownload = await fetch(baseUrl + '/benchmark/evaluations/' + report.cases[0].evaluation.evaluationId + '/artifacts/' + relZip.artifactId + '/content');
  assert.equal(relDownload.status, 200);
  const agentDownload = await fetch(baseUrl + '/benchmark/evaluations/' + report.cases[0].evaluation.evaluationId + '/artifacts/' + agentZip.artifactId + '/content');
  assert.equal(agentDownload.status, 200);

  const filteredRes = await fetch(baseUrl + '/benchmark/experiments/' + created.id + '?condition=tool-timeout&class=FAULT');
  assert.equal(filteredRes.status, 200);
  assert.equal((await filteredRes.json()).pagination.total, 2);
  const badFilterRes = await fetch(baseUrl + '/benchmark/experiments/' + created.id + '?condition=bogus');
  assert.equal(badFilterRes.status, 400);
  assert.equal((await badFilterRes.json()).code, 'CASE_CONDITION_FILTER_INVALID');

  const slot = report.cases.find(c => c.reliability.condition === 'tool-timeout');
  const delRes = await fetch(baseUrl + '/experiments/' + created.id + '/cases/' + encodeURIComponent(slot.caseId), { method: 'DELETE' });
  assert.equal(delRes.status, 409);
  assert.equal((await delRes.json()).code, 'HARBOR_RELIABILITY_CASE_DELETE_UNSUPPORTED');

  const retryRes = await fetch(baseUrl + '/experiments/' + created.id + '/cases/' + encodeURIComponent(slot.caseId) + '/retry', {
    method: 'POST', headers: { 'Idempotency-Key': 'rel-slot-retry' },
  });
  assert.equal(retryRes.status, 202);
  const retryCmd = await benchmark.deviceSocket.claim(context, clientId, true, false, 'harbor');
  assert.equal(retryCmd.input.runIds.length, 1);
  assert.equal(retryCmd.input.reliability, true);
  await benchmark.deviceSocket.acknowledge(context, clientId, retryCmd.messageId, { attempt: retryCmd.attempt, receivedDigest: retryCmd.payload.digest });
  await benchmark.completeHarborJob(context, clientId, retryCmd.messageId, retryCmd.attempt, { kind: 'harbor-job', status: 'succeeded' });

  const copyEnv = await completePrep({ requestId: 'rel-prep-copy', sourceExperimentId: created.id });
  const copied = await benchmark.copy(context, created.id, copyEnv, 'rel-copy-k');
  assert.equal((await benchmark.report(context, copied.id, {})).progress.total, 6);
});

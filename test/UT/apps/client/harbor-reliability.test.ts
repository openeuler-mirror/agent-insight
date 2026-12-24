import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createHarborJobRunner } from '../../../../apps/client/src/capabilities/execution/harbor-job';
import { verifyHarborAgentAssets } from '../../../../apps/client/src/capabilities/execution/harbor-assets';
import { createHarborPreparation } from '../../../../apps/client/src/capabilities/execution/harbor-preparation';
import { parseBenchmarkDelivery, parseHarborJob } from '../../../../apps/client/src/communication/benchmark-channel';

const runExec = promisify(execFile);

test('parseHarborJob accepts reliability: true and parseBenchmarkDelivery keeps timeoutSeconds <= 3600', () => {
  const baseJob = {
    kind: 'harbor-job',
    jobId: 'benchmark-job-1',
    runIds: ['br-11111111-1111-4111-8111-111111111111'],
    bundle: { digest: 'sha256:' + 'a'.repeat(64), sizeBytes: 128 },
    timeoutSeconds: 600,
    callbackToken: 'token-value-at-least-24-bytes-long',
    reliability: true,
    selection: { platform: 'opencode', agent: 'opencode-host.build', model: 'openai/gpt-5' },
  };
  assert.equal(parseHarborJob(baseJob, baseJob.runIds[0])?.reliability, true);
  assert.throws(() => parseHarborJob({ ...baseJob, reliability: false }, baseJob.runIds[0]), /DEVICE_HARBOR_JOB_INVALID/);

  assert.throws(() => parseBenchmarkDelivery({
    runId: 'br-11111111-1111-4111-8111-111111111111',
    caseId: 'case-1',
    externalCaseId: 'ext-1',
    adapterKey: 'orders',
    agent: 'local',
    model: 'm',
    timeoutSeconds: 3601,
    input: 'prompt',
    payload: null,
    callbackToken: 'token-value-at-least-24-bytes-long',
  }), /DEVICE_BENCHMARK_COMMAND_INVALID/);
});

test('createHarborJobRunner requires a selected OpenCode Agent for ordinary and reliability Benchmark jobs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harbor-rel-job-runner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, 'job.py');
  await writeFile(script, '');
  const run = await createHarborJobRunner({
    cache: root,
    script,
    prepare: async () => ({ binary: '/usr/bin/env', python: 'python3' }),
  }, { url: 'http://127.0.0.1:1', projectId: 'default', clientId: 'dev-1', token: 'token-value-at-least-24-bytes-long' });

  for (const reliability of [true, undefined] as const) {
    const outcome = await run({
      kind: 'harbor-job',
      jobId: 'job-1',
      runIds: ['br-11111111-1111-4111-8111-111111111111'],
      bundle: { digest: 'sha256:' + 'a'.repeat(64), sizeBytes: 10 },
      timeoutSeconds: 60,
      callbackToken: 'token-value-at-least-24-bytes-long',
      reliability,
      selection: { platform: 'opencode', agent: 'opencode', model: 'openai/gpt-5' },
    }, join(root, 'workspace'), {
      async progress() {},
      async complete() {},
    }, AbortSignal.timeout(5000));
    assert.deepEqual(outcome, { kind: 'harbor-job', status: 'failed', issue: reliability
      ? 'DEVICE_HARBOR_RELIABILITY_AGENT_UNSUPPORTED' : 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE' });
  }
});

test('checkHarbor validates reliability version, mounted OpenCode, Reliable* schemas, jiuwenswarm precheck, and enterprise --reliability flag', async () => {
  const calls: { file: string; args: string[] }[] = [];
  let catalogVersion = 'sha256:v1';
  let checkAgentResponse = JSON.stringify({ ready: true });
  let schemaShouldFail = false;
  let jiuwenPrechecked = 0;

  let preparations = 0;

  const checkHarbor = createHarborPreparation({
    script: '/tmp/harbor/job.py',
    openCode: '/usr/bin/opencode',
    prepare: async (_signal, validate) => {
      await validate?.();
      preparations++;
      return { binary: '/tmp/venv/bin/harbor', python: '/tmp/venv/bin/python' };
    },
    verifyAssets: async () => {},
    checkOpenCode: async () => undefined,
    checkXiaoO: async () => undefined,
    resolveJiuwen: async () => { jiuwenPrechecked++; return undefined; },
    checkEnterprise: async () => undefined,
    prepareEnterprise: async () => {},
    probe: async (file, args) => {
      calls.push({ file, args });
      if (args[1] === 'reliability-catalog') return JSON.stringify({ version: catalogVersion });
      if (args[1] === 'check-agent') return checkAgentResponse;
      if (args[0] === 'agent' && args[1] === 'schema') return schemaShouldFail ? undefined : '{}';
      return '';
    },
  });

  // 1. Non-mounted OpenCode rejected without preparing Harbor runtime
  assert.deepEqual(await checkHarbor({
    kind: 'harbor-prepare', platform: 'opencode', agent: 'opencode', model: 'openai/gpt-5',
    reliability: { catalogVersion: 'sha256:v1' },
  }, AbortSignal.timeout(5000)), {
    kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_AGENT_UNSUPPORTED',
  });
  assert.equal(preparations, 0);

  // 2. Catalog version mismatch rejected
  catalogVersion = 'sha256:v2';
  assert.deepEqual(await checkHarbor({
    kind: 'harbor-prepare', platform: 'opencode', agent: 'opencode-host.build', model: 'openai/gpt-5',
    reliability: { catalogVersion: 'sha256:v1' },
  }, AbortSignal.timeout(5000)), {
    kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH',
  });

  // 3. Matching version checks ReliableOpenCodeMounted schema
  catalogVersion = 'sha256:v1';
  calls.length = 0;
  assert.deepEqual(await checkHarbor({
    kind: 'harbor-prepare', platform: 'opencode', agent: 'opencode-host.build', model: 'openai/gpt-5',
    reliability: { catalogVersion: 'sha256:v1' },
  }, AbortSignal.timeout(5000)), {
    kind: 'harbor-prepare', reliability: { protocol: 'harbor-reliability/v1', catalogVersion },
  });
  assert.ok(calls.some(c => c.args.join(' ') === 'agent schema reliability.agents:ReliableOpenCodeMounted --json'));

  // 4. JiuwenSwarm sandbox model connectivity precheck + ReliableJiuwenSwarm schema
  calls.length = 0;
  assert.deepEqual(await checkHarbor({
    kind: 'harbor-prepare', platform: 'openjiuwen', agent: 'jiuwenswarm', model: 'jiuwen-m1',
    reliability: { catalogVersion: 'sha256:v1' },
  }, AbortSignal.timeout(5000)), {
    kind: 'harbor-prepare', reliability: { protocol: 'harbor-reliability/v1', catalogVersion },
  });
  assert.equal(jiuwenPrechecked, 1);
  assert.ok(calls.some(c => c.args.join(' ') === 'agent schema reliability.agents:ReliableJiuwenSwarm --json'));

  // 5. JiuwenSwarm enterprise passes --reliability and --catalog-version to check-agent & checks ReliableJiuwenEnterprise
  calls.length = 0;
  assert.deepEqual(await checkHarbor({
    kind: 'harbor-prepare', platform: 'openjiuwen', agent: 'jiuwen-ee-0123456789abcdef0123456789abcdef', model: 'jiuwen-m1',
    reliability: { catalogVersion: 'sha256:v1' },
  }, AbortSignal.timeout(5000)), {
    kind: 'harbor-prepare', reliability: { protocol: 'harbor-reliability/v1', catalogVersion },
  });
  const enterpriseCheck = calls.find(c => c.args[1] === 'check-agent');
  assert.ok(enterpriseCheck);
  assert.ok(enterpriseCheck.args.includes('--reliability'));
  assert.ok(enterpriseCheck.args.includes('--catalog-version'));
  assert.ok(calls.some(c => c.args.join(' ') === 'agent schema jiuwen_enterprise_agent:ReliableJiuwenEnterprise --json'));

  // 6. Enterprise upgrade required issue surfaced from check-agent JSON
  checkAgentResponse = JSON.stringify({ ready: false, issue: 'DEVICE_HARBOR_RELIABILITY_ENTERPRISE_UPGRADE_REQUIRED' });
  assert.deepEqual(await checkHarbor({
    kind: 'harbor-prepare', platform: 'openjiuwen', agent: 'jiuwen-ee-0123456789abcdef0123456789abcdef', model: 'jiuwen-m1',
    reliability: { catalogVersion: 'sha256:v1' },
  }, AbortSignal.timeout(5000)), {
    kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_ENTERPRISE_UPGRADE_REQUIRED',
  });

  // 7. Missing Reliable* adapter schema returns DEVICE_HARBOR_ADAPTER_UNAVAILABLE
  checkAgentResponse = JSON.stringify({ ready: true });
  schemaShouldFail = true;
  assert.deepEqual(await checkHarbor({
    kind: 'harbor-prepare', platform: 'xiaoo', agent: 'xiaoo', model: 'xiaoo-m1',
    reliability: { catalogVersion: 'sha256:v1' },
  }, AbortSignal.timeout(5000)), {
    kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_ADAPTER_UNAVAILABLE',
  });
});

test('build-device-client.mjs bundles reliability/opencode/index.ts into device-client.cjs', async t => {
  const out = await mkdtemp(join(tmpdir(), 'device-client-bundle-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  await mkdir(out, { recursive: true });
  await runExec(process.execPath, [resolve('deploy/collectors/build-device-client.mjs'), out]);
  const bundle = await readFile(join(out, 'device-client.cjs'), 'utf8');
  assert.ok(bundle.includes('reliability/opencode/index.ts'), 'bundled device-client.cjs must include reliability/opencode/index.ts');
  assert.ok(bundle.includes('reliability/__init__.py'), 'bundled device-client.cjs must include reliability/__init__.py');
});

test('Jiuwen preflight requires the bundled runtime recipe and lock alongside the extension', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harbor-jiuwen-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'jiuwen_extension'));
  const script = join(root, 'job.py');
  for (const file of ['jiuwen_extension/extension.py', 'jiuwen_extension/extension.yaml', 'jiuwen-runtime.lock']) {
    await writeFile(join(root, file), '');
  }
  await assert.rejects(verifyHarborAgentAssets(script, 'jiuwenswarm'), /DEVICE_HARBOR_JIUWEN_ASSETS_MISSING/);
  await writeFile(join(root, 'jiuwen-runtime.sh'), '');
  await verifyHarborAgentAssets(script, 'jiuwenswarm');
});

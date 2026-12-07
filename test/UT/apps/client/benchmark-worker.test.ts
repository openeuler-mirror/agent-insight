import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBenchmarkRunner } from '../../../../apps/client/src/handlers/benchmark-execution';

const deviceTask = { runId: 'stopped-run', caseId: 'case-2', externalCaseId: 'external-2',
  adapterKey: 'fixture', agent: 'local', model: 'local/fixture', timeoutSeconds: 30, input: 'original task', payload: null };

test('will not collect an artifact symlink outside the executed workspace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ai-benchmark-device-artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = join(root, 'runner');
  const output = join(root, 'workspace');
  const outside = join(root, 'outside.txt');
  await mkdir(output, { mode: 0o700 });
  await writeFile(outside, 'not benchmark output');
  await writeFile(runner, `#!${process.execPath}
const fs = require('node:fs');
fs.readFileSync(0, 'utf8');
fs.symlinkSync(${JSON.stringify(outside)}, 'answer.txt');
process.stdout.write(JSON.stringify({ artifacts: [{name: 'answer.txt', mediaType: 'text/plain'}] }));
`, { mode: 0o700 });
  const result = await (await createBenchmarkRunner(runner))(deviceTask, output);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.equal(result.error.code, 'DEVICE_BENCHMARK_ARTIFACT_INVALID');
  assert.deepEqual(result.artifacts, []);
});

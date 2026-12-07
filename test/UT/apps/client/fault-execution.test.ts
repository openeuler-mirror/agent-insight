import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createFaultExecutionHandler } from '../../../../apps/client/src/handlers/fault-execution';
import type { DeviceSocketCommand } from '../../../../packages/core/foundation/device-protocol/schemas/socket';

test('executes an enabled native runner only within its registered workspace', { skip: process.platform === 'win32' }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'insight-fault-handler-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const output = join(home, 'reports'), work = join(home, 'work'), binary = join(home, 'runner.cjs'), inventory = join(home, 'inventory.json');
  await Promise.all([mkdir(output), mkdir(join(work, 'default'), { recursive: true })]);
  await symlink(output, join(work, 'outside'));
  const platforms = { opencode: { ready: true, agents: [{ id: 'build', label: 'Build' }], models: [] } };
  await writeFile(inventory, JSON.stringify(platforms));
  await writeFile(binary, '#!' + process.execPath + '\n' + `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const parameters = Object.fromEntries(process.argv.slice(3).filter(value => value.includes('=')).map(value => value.split(/=(.*)/s).slice(0,2)));
assert.equal(process.env.FAULT_WORKER_TOKEN, undefined);
assert.equal(process.cwd(), ${JSON.stringify(join(work, 'default'))});
if (parameters['--prompt'] === 'hold for stop') {
  process.on('SIGTERM', () => {
    fs.writeFileSync('stopped', 'SIGTERM');
    process.exit(0);
  });
  fs.writeFileSync('started', String(process.pid));
  setInterval(() => {}, 1000);
} else {
  assert.equal(parameters['--prompt'], 'a prompt with = symbols');
  const directory = join(parameters['--output-dir'], parameters['--run-id']);
  fs.mkdirSync(directory);
  fs.writeFileSync(join(directory, 'collect-result.json'), JSON.stringify({sessionTaskId:'ses_native', leaseToken:'unexpected', stopped:true}));
}
`, { mode: 0o700 });
  const handler = await createFaultExecutionHandler({ FAULT_WORKER_RUNNER: binary, FAULT_WORKER_INVENTORY: inventory,
    FAULT_WORKER_WORKSPACE_ROOT: work, FAULT_WORKER_OUTPUT_DIRECTORY: output, FAULT_WORKER_FORWARD_ENV: 'FAULT_WORKER_TOKEN',
    FAULT_WORKER_TOKEN: 'must-not-forward' });
  assert.ok(handler);
  assert.deepEqual(handler.capability, { type: 'fault.execute', version: '1', inventory: { platforms, catalogScenarios: true } });
  const input = { runId: 'b0bee222-e368-47a9-a5cc-a16c408b257d', taskKey: 'bedf6e3a-64e0-493d-a3df-367ec1f9da1d',
    platform: 'opencode', agent: 'build', model: null, prompt: 'a prompt with = symbols', fault: 'thinking-dead-loop',
    submode: '2', workspaceLogical: 'default', timeoutSeconds: 5 };
  const command: DeviceSocketCommand = { type: 'fault.execute', version: '1', attempt: 1, input,
    messageId: input.runId, correlationId: input.taskKey, payload: { id: 'input', revision: '1', digest: 'digest', sizeBytes: 1, projectId: 'default' } };
  assert.deepEqual(await handler.execute(command), { sessionTaskId: 'ses_native' });
  assert.deepEqual(await handler.execute({ ...command, correlationId: 'other' }), { error: 'FAULT_WORKER_RUN_FAILED' });
  assert.deepEqual(await handler.execute({ ...command, input: { ...input, workspaceLogical: 'outside' } }), { error: 'FAULT_WORKER_RUN_FAILED' });
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(3_000);
  const execution = handler.execute({ ...command, input: { ...input, prompt: 'hold for stop' } }, AbortSignal.any([controller.signal, deadline]));
  execution.catch(() => undefined);
  const started = join(work, 'default', 'started');
  let pid: number | undefined;
  while (!pid) {
    deadline.throwIfAborted();
    pid = Number(await readFile(started, 'utf8').catch(() => undefined));
    if (!pid) await delay(20, undefined, { signal: deadline });
  }
  controller.abort();
  await assert.rejects(execution, { name: 'AbortError' });
  assert.equal(await readFile(join(work, 'default', 'stopped'), 'utf8'), 'SIGTERM');
  assert.throws(() => process.kill(pid!, 0), { code: 'ESRCH' });
});

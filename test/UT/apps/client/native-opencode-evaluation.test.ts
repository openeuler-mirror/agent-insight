import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readOpenCodeSkillProfile, resolveOpenCodeAgent } from '../../../../apps/client/src/capabilities/execution/device-platforms';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeHarborPython } from '../../../../apps/client/src/capabilities/execution/harbor-runtime';
import { createNativeOpenCodeEvaluationRuntime } from '../../../../apps/client/src/capabilities/execution/native-opencode-evaluation';
import type { DeviceEvaluationInput } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const input: DeviceEvaluationInput = {
  executionMode: 'harbor', runtime: { platform: 'opencode', agent: 'custom-agent' }, runId: 'run-1', caseId: 'case-1', prompt: '--auto is prompt data', timeoutMs: 5_000,
  traceId: '1'.repeat(32), spanId: '2'.repeat(16), model: 'local/requested',
};

async function fixture(t: TestContext, python?: string) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'native-opencode 测试-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const binary = join(cwd, 'opencode');
  const configPath = join(cwd, 'opencode.json');
  const execution = join(cwd, 'execution.json');
  await writeFile(configPath, '{"plugins":["local-user-plugin"]}');
  await writeFile(binary, `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const value = name => args[args.indexOf(name) + 1];
if (args[0] === '--version') { console.log('opencode v2.0.32'); process.exit(0); }
const requestedSession = value('--session');
const spool = process.env.AGENT_INSIGHT_OPENCODE_EVALUATION_SPOOL;
const prompt = fs.readFileSync(0, 'utf8');
assert.equal(path.basename(process.cwd()), 'workspace');
assert.equal(process.env.HOME, ${JSON.stringify(process.env.HOME)});
assert.equal(process.env.XDG_DATA_HOME, ${JSON.stringify(process.env.XDG_DATA_HOME)});
assert.equal(process.env.OPENCODE_CONFIG, ${JSON.stringify(configPath)});
assert.deepEqual(JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, 'utf8')).plugins, ['local-user-plugin']);
assert.equal(process.env.DEVICE_CLIENT_TOKEN, undefined);
assert.equal(value('--agent'), prompt === 'choose plan' || prompt === 'wrong agent' ? 'plan' : 'custom-agent');
assert.equal(value('--model'), 'local/requested');
assert.ok(args.includes('--standalone') && !args.includes('--auto'));
assert.match(requestedSession, /^ses_[0-9a-f]{26}$/);
assert.ok(path.isAbsolute(spool));
fs.writeFileSync(${JSON.stringify(execution)}, JSON.stringify({ sid:requestedSession, spool, prompt, pid:process.pid, cwd:process.cwd() }));
if (prompt === 'recovered') console.log(JSON.stringify({type:'error',error:{type:'provider.transport'}}));
const retry = prompt.startsWith('retry ');
if (retry) {
  console.log(JSON.stringify({type:'error', sessionID:prompt === 'retry foreign' ? 'other' : requestedSession,
    error:{type:'provider.transport', message:'ECONNRESET'}}));
  process.exitCode = prompt === 'retry exit 2' ? 2 : 1;
  if (prompt === 'retry missing') return;
  if (prompt === 'retry mixed') console.log(JSON.stringify({type:'error', sessionID:requestedSession, error:{type:'other'}}));
}
if (prompt === 'tls') {
  console.log('a'.repeat(70000));
  process.stdout.write(JSON.stringify({type:'error',error:{type:'provider.transport',message:'UNKNOWN_CERTIFICATE_VERIFICATION_ERROR private-data'}}));
  process.exitCode = 1;
}
if (prompt === 'no evidence') process.exit(0);
if (prompt === 'timeout') {
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)']);
  fs.writeFileSync(${JSON.stringify(execution)} + '.child', String(child.pid));
  setInterval(() => {}, 60_000);
}
const sid = prompt === 'foreign evidence' ? 'ses_wrong_case' : requestedSession;
const date = Date.now() - 1000;
const event = (type, properties, t) => ({ t, kind:'event', sessionID:sid,
  payload:{ type, event:{ properties } } });
const dir = path.join(spool, 'today');
fs.mkdirSync(dir, { recursive:true });
const turn = fs.readdirSync(dir).length;
const user = 'user-' + turn, answer = 'answer-' + turn;
const records = [
  event('message.updated', { info:{ id:user, sessionID:sid, role:'user', time:{ created:date } } }, date),
  event('message.part.updated', { part:{ id:'input-' + turn, sessionID:sid, messageID:user, type:'text', text:prompt } }, date + 1),
];
if (retry && prompt !== 'retry no failure') {
  records.push(event('message.updated', { info:{ id:'error-' + turn, sessionID:sid, role:'assistant', agent:value('--agent'), finish:'error',
    error:{message:'ECONNRESET'}, time:{created:date + 2, completed:date + 3} } }, date + 3));
}
records.push(
  event('message.updated', { info:{ id:answer, sessionID:sid, role:'assistant', agent:prompt === 'wrong agent' ? 'build' : value('--agent'),
    finish:prompt === 'retry truncated' ? 'length' : 'stop', modelID:'requested', time:{ created:date + 4, completed:date + 6 } } }, date + 6),
  event('message.part.updated', { part:{ id:'output-' + turn, sessionID:sid, messageID:answer, type:'text',
    text:prompt === 'retry empty' ? ' ' : 'Local answer' } }, date + 5),
  { t:date+7, kind:'execution.terminal', sessionID:sid, payload:{ status:prompt === 'retry failed' ? 'failed' : 'success' } },
);
fs.writeFileSync(path.join(dir, 'events-' + turn + '.jsonl'), records.map(value => JSON.stringify(value)).join('\\n') + '\\n');
`, { mode: 0o700 });
  const archives = join(cwd, 'archives');
  const harbor = async () => ({ python: python ?? 'python3', archives,
    script: resolve(python ? 'extensions/evaluation/benchmarks/harbor/native_trial.py' : 'test/support/native-trial-fixture.py') });
  return { runtime: createNativeOpenCodeEvaluationRuntime({ binary, cwd, configPath, harbor }), execution, archives };
}

test('runs OpenCode in the configured device environment and uses the completed native Trace', async t => {
  const originalDataHome = process.env.XDG_DATA_HOME;
  const dataHome = await mkdtemp(join(tmpdir(), 'opencode-local-data-'));
  process.env.XDG_DATA_HOME = dataHome;
  t.after(async () => {
    if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = originalDataHome;
    await rm(dataHome, { recursive: true, force: true });
  });
  const { runtime, execution } = await fixture(t);
  const originalToken = process.env.DEVICE_CLIENT_TOKEN;
  process.env.DEVICE_CLIENT_TOKEN = 'fixture-token';
  t.after(() => {
    if (originalToken === undefined) delete process.env.DEVICE_CLIENT_TOKEN;
    else process.env.DEVICE_CLIENT_TOKEN = originalToken;
  });
  const result = await runtime.execute(input);
  assert.equal(result.text, 'Local answer');
  const spans = result.trace.resourceSpans[0].scopeSpans[0].spans;
  assert.ok(spans.length > 1);
  const root = spans.find(span => !span.parentSpanId);
  assert.equal(root?.name, 'invoke_agent custom-agent');
  assert.ok(spans.some(span => span.parentSpanId === root?.spanId));
  const first = JSON.parse(await readFile(execution, 'utf8'));
  assert.equal(first.prompt, input.prompt);
  await assert.rejects(readFile(join(first.spool, 'today', 'events-0.jsonl')), { code: 'ENOENT' });
  await runtime.execute(input);
  const second = JSON.parse(await readFile(execution, 'utf8'));
  assert.notEqual(second.sid, first.sid);
  assert.notEqual(second.spool, first.spool);
  const runtimeAgent = { platform: 'opencode' as const, agent: 'plan' };
  const planned = await runtime.execute({ ...input, prompt: 'choose plan', runtime: runtimeAgent });
  assert.equal(planned.trace.resourceSpans[0].scopeSpans[0].spans.find(span => !span.parentSpanId)?.name, 'invoke_agent plan');
  await assert.rejects(runtime.execute({ ...input, prompt: 'wrong agent', runtime: runtimeAgent }),
    error => error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_TRACE_UNAVAILABLE');
});

test('rejects a successful CLI exit unless it captured the requested session', async t => {
  const { runtime } = await fixture(t);
  assert.equal((await runtime.execute({ ...input, prompt: 'recovered' })).text, 'Local answer');
  await assert.rejects(runtime.execute({ ...input, prompt: 'tls' }), error =>
    error instanceof ApplicationError && error.definition.code === 'DEVICE_MODEL_TLS_FAILED' && !error.message.includes('private-data'));
  for (const prompt of ['no evidence', 'foreign evidence']) {
    await assert.rejects(runtime.execute({ ...input, prompt }), error =>
      error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_TRACE_UNAVAILABLE');
  }
});

test('accepts exit 1 only for a transport error recovered in the same OpenCode turn', async t => {
  const { runtime, execution } = await fixture(t);
  assert.equal((await runtime.execute({ ...input, prompt: 'retry ok' })).text, 'Local answer');
  for (const prompt of ['retry missing', 'retry empty', 'retry truncated', 'retry failed', 'retry foreign',
    'retry no failure', 'retry exit 2', 'retry mixed']) {
    await assert.rejects(runtime.execute({ ...input, prompt }), error =>
      error instanceof ApplicationError && error.definition.code === 'DEVICE_MODEL_CONNECTION_FAILED', prompt);
  }
  const conversation = (first: string, second: string): DeviceEvaluationInput => ({
    ...input, conversation: { version: 1, turns: [{ id: '1', input: first }, { id: '2', input: second }] },
  });
  assert.equal((await runtime.execute(conversation('retry ok', 'retry ok'))).text, 'Local answer');
  await assert.rejects(runtime.execute(conversation('retry ok', 'retry missing')), error =>
    error instanceof ApplicationError && error.definition.code === 'DEVICE_MODEL_CONNECTION_FAILED');
  await assert.rejects(runtime.execute(conversation('retry failed', 'do not execute')), error =>
    error instanceof ApplicationError && error.definition.code === 'DEVICE_MODEL_CONNECTION_FAILED');
  assert.equal(JSON.parse(await readFile(execution, 'utf8')).prompt, 'retry failed');
});

test('terminates the local process at the device command timeout', async t => {
  const { runtime } = await fixture(t);
  await assert.rejects(runtime.execute({ ...input, prompt: 'timeout', timeoutMs: 500 }), error =>
    error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_TIMEOUT');
});

test('concurrent Skill profile reads do not start competing standalone servers against one OpenCode database', async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'native-opencode-profile-test-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, 'plugins'));
  await writeFile(join(cwd, 'plugins', 'opencode-collector.js'), '');
  const binary = join(cwd, 'opencode');
  await writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const lock = __dirname + '/state.lock';
try { fs.mkdirSync(lock); }
catch { fs.writeFileSync(__dirname + '/overlap','locked'); process.exit(1); }
setTimeout(() => {
  fs.rmdirSync(lock);
  console.log(JSON.stringify(process.argv.includes('config.get')
    ? [{ type:'directory', path:__dirname }]
    : [{ id:'orders', mode:'primary' }]));
}, 90);
`, { mode: 0o700 });
  const profiles = await Promise.all([readOpenCodeSkillProfile(binary, 'orders'), readOpenCodeSkillProfile(binary, 'orders')]);
  await assert.rejects(readFile(join(cwd,'overlap')), { code:'ENOENT' });
  assert.ok(profiles.every(profile => profile?.collector === join(cwd,'plugins','opencode-collector.js')));
});

test('an empty OpenCode 2 agent catalog permits only the unmodified built-in build Agent', async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'native-opencode-empty-catalog-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const binary = join(cwd, 'opencode');
  const settings = join(cwd, 'profile.json');
  await writeFile(binary, `#!/usr/bin/env node
const state = require('./profile.json');
if (process.argv.includes('--version')) console.log(state.version);
else if (process.argv.includes('agent.list')) console.log(JSON.stringify(state.catalog));
else if (process.argv.includes('config.get')) console.log(JSON.stringify([{type: 'document', info: state.info}]));
else process.exitCode = 1;
`, { mode: 0o700 });
  const load = (id = 'build') => resolveOpenCodeAgent(binary, id, new AbortController().signal);
  const state = (changes: object) => writeFile(settings, JSON.stringify({ version: '2.0.32', catalog: [], info: {}, ...changes }));
  await state({});
  assert.deepEqual(JSON.parse(await load()), { mode: 'primary' });
  await assert.rejects(load('unlisted'), /DEVICE_OPENCODE_AGENT_UNAVAILABLE/);
  for (const entry of [
    { info: { agents: { build: { disabled: true } } } },
    { catalog: [{ id: 'build', mode: 'primary', hidden: true }] },
    { catalog: [{ id: 'build', mode: 'primary', disabled: true }] },
    { catalog: [{ id: 'other', mode: 'primary' }] },
    { info: null }, { version: '1.0.0' }, { catalog: null },
  ]) {
    await state(entry);
    await assert.rejects(load(), /DEVICE_OPENCODE_AGENT_UNAVAILABLE/);
  }
});

test('a failed Harbor launch cannot start OpenCode through a fallback', async t => {
  const { runtime, execution, archives } = await fixture(t, join(tmpdir(), 'missing-harbor-python'));
  await assert.rejects(runtime.execute({ ...input, runtime: { platform: 'opencode', agent: 'custom-agent' } }),
    error => error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_FAILED');
  await assert.rejects(readFile(execution), { code: 'ENOENT' });
  assert.deepEqual(await readdir(archives), []);
  await assert.rejects(runtime.execute({ ...input, skillExecution: { skill: {
    name: 'login-review', version: 1, files: { 'SKILL.md': 'test', 'scripts/run.sh': 'exit 0' },
  } } }), error => error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_FAILED');
  assert.deepEqual(await readdir(archives), []);
  await assert.rejects(runtime.execute({ ...input, runtime: undefined }));
  await assert.rejects(readFile(execution), { code: 'ENOENT' });
});

test('Harbor keeps one source Trial per named OpenCode session and cancels only the selected process group',
  { timeout: 30_000 }, async t => {
    const python = await nativeHarborPython(tmpdir(), AbortSignal.timeout(5000)).catch(() => undefined);
    if (!python) return t.skip('requires a compatible Harbor environment');
    const { runtime, execution, archives } = await fixture(t, python);
    const trial = { ...input, timeoutMs: 15_000, runtime: { platform: 'opencode' as const, agent: 'custom-agent' } };
    const controller = new AbortController();
    const abort = new Error('cancelled by test');
    const cancelled = assert.rejects(runtime.execute({ ...trial, prompt: 'timeout' }, controller.signal), abort);
    let pid = 0;
    for (let i = 0; i < 120 && !pid; i++) {
      await delay(50);
      pid = Number(await readFile(execution + '.child', 'utf8').catch(() => ''));
    }
    const waiting = JSON.parse(await readFile(execution, 'utf8'));
    const runs = Array.from({ length: 4 }, (_, i) => runtime.execute({ ...trial, caseId: 'case-' + i,
      traceId: String(i + 1).repeat(32), prompt: '中文 --auto $(echo data) ' + i }));
    controller.abort(abort);
    await cancelled;
    const results = await Promise.all(runs);
    assert.ok(results.every(r => r.text === 'Local answer'));
    assert.ok(pid > 0);
    for (const processId of [pid, waiting.pid]) assert.throws(() => process.kill(processId, 0), { code: 'ESRCH' });
    await assert.rejects(realpath(waiting.cwd), { code: 'ENOENT' });
    const ids = new Set();
    const cases = new Set();
    for (const name of await readdir(archives)) {
      const dir = join(archives, name);
      const receipt = JSON.parse(await readFile(join(dir, 'complete.json'), 'utf8'));
      const result = JSON.parse(await readFile(join(dir, 'source/result.json'), 'utf8'));
      assert.equal(result.id, receipt.trialId);
      assert.equal(result.config.agent.import_path, 'opencode_v2:OpenCodeMounted');
      assert.equal(result.config.environment.import_path, 'insight_native:NativeEnvironment');
      assert.equal(result.config.verifier.disable, true);
      assert.equal(result.agent_info.version, '2.0.32');
      cases.add(receipt.caseId);
      assert.equal(receipt.traceId, String(Number(receipt.caseId.slice(-1)) + 1).repeat(32));
      assert.equal(await readFile(join(dir, 'source/artifacts/tmp/answer.txt'), 'utf8'), 'Local answer');
      assert.equal(await readFile(join(dir, 'task/instruction.md'), 'utf8'), '中文 --auto $(echo data) ' + receipt.caseId.slice(-1));
      assert.ok(!(await readdir(dir)).some(file => file.startsWith('native-')));
      ids.add(receipt.trialId);
    }
    assert.equal(ids.size, 4);
    assert.equal(cases.size, 4);
    await assert.rejects(runtime.execute({ ...trial, prompt: 'no evidence' }),
      error => error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_TRACE_UNAVAILABLE');
    await assert.rejects(runtime.execute({ ...trial, timeoutMs: 50 }),
      error => error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_TIMEOUT');
    assert.equal((await readdir(archives)).length, 4);
  });

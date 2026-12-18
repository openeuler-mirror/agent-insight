import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createNativeOpenCodeEvaluationRuntime } from '../../../../apps/client/src/capabilities/execution/native-opencode-evaluation';
import type { DeviceEvaluationInput } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const input: DeviceEvaluationInput = {
  runId: 'run-1', caseId: 'case-1', prompt: '--auto is prompt data', timeoutMs: 5_000,
  traceId: '1'.repeat(32), spanId: '2'.repeat(16), model: 'local/requested',
};

async function fixture(t: TestContext) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'native-opencode-test-')));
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
const requestedSession = value('--session');
const spool = process.env.AGENT_INSIGHT_OPENCODE_EVALUATION_SPOOL;
const prompt = fs.readFileSync(0, 'utf8');
assert.equal(process.cwd(), ${JSON.stringify(cwd)});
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
fs.writeFileSync(${JSON.stringify(execution)}, JSON.stringify({ sid:requestedSession, spool, prompt }));
if (prompt === 'recovered') console.log(JSON.stringify({type:'error',error:{type:'provider.transport'}}));
if (prompt === 'tls') {
  console.log('a'.repeat(70000));
  process.stdout.write(JSON.stringify({type:'error',error:{type:'provider.transport',message:'UNKNOWN_CERTIFICATE_VERIFICATION_ERROR private-data'}}));
  process.exitCode = 1;
}
if (prompt === 'no evidence') process.exit(0);
if (prompt === 'timeout') setInterval(() => {}, 60_000);
const sid = prompt === 'foreign evidence' ? 'ses_wrong_case' : requestedSession;
const date = Date.now() - 1000;
const event = (type, properties, t) => ({ t, kind:'event', sessionID:sid,
  payload:{ type, event:{ properties } } });
const dir = path.join(spool, 'today');
fs.mkdirSync(dir, { recursive:true });
const records = [
  event('message.updated', { info:{ id:'user', sessionID:sid, role:'user', time:{ created:date } } }, date),
  event('message.part.updated', { part:{ id:'input', sessionID:sid, messageID:'user', type:'text', text:prompt } }, date + 1),
  event('message.updated', { info:{ id:'answer', sessionID:sid, role:'assistant', agent:prompt === 'wrong agent' ? 'build' : value('--agent'), modelID:'requested', time:{ created:date + 2, completed:date + 4 } } }, date + 4),
  event('message.part.updated', { part:{ id:'output', sessionID:sid, messageID:'answer', type:'text', text:'Local answer' } }, date + 3),
  { t:date+5, kind:'execution.terminal', sessionID:sid, payload:{ status:'success' } },
];
fs.writeFileSync(path.join(dir, 'events.jsonl'), records.map(value => JSON.stringify(value)).join('\\n') + '\\n');
`, { mode: 0o700 });
  return { runtime: createNativeOpenCodeEvaluationRuntime({ binary, cwd, configPath, agent: 'custom-agent' }), execution };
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
  await assert.rejects(readFile(join(first.spool, 'today', 'events.jsonl')), { code: 'ENOENT' });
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

test('terminates the local process at the device command timeout', async t => {
  const { runtime } = await fixture(t);
  await assert.rejects(runtime.execute({ ...input, prompt: 'timeout', timeoutMs: 500 }), error =>
    error instanceof ApplicationError && error.definition.code === 'DEVICE_OPENCODE_TIMEOUT');
});

import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createTraceDiagnosisAnalyzer } from '../../../../../extensions/diagnosis/analyzers/diagnosis';
import { spans, traceId } from '../../../../support/diagnosis/pr711-model';
import { createOpenCodeRuntime } from '../../../../../packages/core/foundation/agent-runtime/adapters/opencode';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

const context = { requestId: 'request', projectId: 'project', principalId: 'operator' };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'insight-opencode-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, 'config.json');
  await writeFile(configPath, JSON.stringify({
    providers: {
      local: {
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: 'http://127.0.0.1:8080/v1', apiKey: 'fixture-only' },
        models: { test: { name: 'Fixture', limit: { context: 8192, output: 512 } } },
      },
    },
    permissions: [{ action: '*', resource: '*', effect: 'allow' }],
    plugins: ['/foreign/plugin'],
  }), { mode: 0o600 });
  return { root, configPath, model: 'local/test' };
}

async function protocolBinary(t: TestContext) {
  const options = await fixture(t);
  const binary = join(options.root, 'opencode');
  await writeFile(binary, `#!${process.execPath}
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const config = JSON.parse(readFileSync(process.env.OPENCODE_CONFIG, 'utf8'));
const args = process.argv.slice(2);
assert.equal(process.env.OBS_TOKEN, undefined);
assert.equal(process.env.INSIGHT_RUNTIME_PLATFORM_SECRET, undefined);
assert.notEqual(process.env.HOME, ${JSON.stringify(options.root)});
assert.ok(resolve(process.cwd(), '..') === process.env.HOME);
assert.deepEqual(config.permissions, [{ action: '*', resource: '*', effect: 'deny' }]);
assert.deepEqual(config.agents.build.permissions, config.permissions);
assert.deepEqual(config.plugins, []);
assert.deepEqual(config.policies, ['mcp.use', 'skill.use', 'plugin.use'].map(action => ({ action, resource: '*', effect: 'deny' })),
  'Block external extensions without blocking the selected provider');
assert.deepEqual(config.mcp, { servers: {} });
assert.equal(Object.keys(config.providers).join(), 'local');
if (args[0] === 'api') {
  assert.deepEqual(args, ['api', '--standalone', 'config.get']);
  console.log(JSON.stringify([{type:'document',path:process.env.OPENCODE_CONFIG,info:config}]));
} else {
  assert.deepEqual(args, ['run', '--standalone', '--format', 'json', '--model', 'local/test', '--agent', 'build', '--title', 'Evaluation case']);
  assert.deepEqual(readdirSync(process.cwd()), []);
  writeFileSync(${JSON.stringify(join(options.root, 'cwd'))}, process.cwd());
  const prompt = readFileSync(0, 'utf8');
  if (prompt === 'timeout') {
    setInterval(() => {}, 60_000);
  } else if (prompt === 'too-big') {
    process.stdout.write('x'.repeat(2 * 1024 * 1024));
  } else {
    const event = (type, part, sessionID = 'session') => console.log(JSON.stringify({ type, sessionID, part: { messageID: 'msg', ...part } }));
    event('step_start', {});
    event('text', { type: 'text', text: ' fixture answer ' });
    if (prompt === 'provider-error') event('error', { message: 'SENSITIVE_PROVIDER_DETAIL' });
    if (prompt !== 'unfinished') event('step_finish', { reason: prompt === 'length' ? 'length' : 'stop' },
      prompt === 'mixed-session' ? 'other-session' : undefined);
  }
}
`, { mode: 0o700 });
  return { ...options, binary };
}

test('runs a standalone process with isolated config and preserves the assistant text and session ID', async t => {
  const options = await protocolBinary(t);
  const original = process.env.INSIGHT_RUNTIME_PLATFORM_SECRET;
  process.env.INSIGHT_RUNTIME_PLATFORM_SECRET = 'platform-credential';
  t.after(() => {
    if (original === undefined) delete process.env.INSIGHT_RUNTIME_PLATFORM_SECRET;
    else process.env.INSIGHT_RUNTIME_PLATFORM_SECRET = original;
  });
  const runtime = createOpenCodeRuntime(options);
  const { sessionId, ...result } = await runtime.run(context, { agentKey: 'opencode', prompt: '--auto' });
  assert.equal(sessionId, 'session');
  assert.deepEqual(result, { text: ' fixture answer ', artifacts: [] });
  const cwd = await readFile(join(options.root, 'cwd'), 'utf8');
  await assert.rejects(readdir(cwd), { code: 'ENOENT' });
});

test('fails on malformed or unfinished runs without publishing partial text or provider details', async t => {
  const runtime = createOpenCodeRuntime(await protocolBinary(t));
  for (const prompt of ['unfinished', 'provider-error', 'length', 'mixed-session', 'too-big']) {
    await assert.rejects(runtime.run(context, { agentKey: 'opencode', prompt }), error => {
      assert.match(String(error), /OpenCode/);
      assert.doesNotMatch(String(error), /SENSITIVE_PROVIDER_DETAIL|fixture answer/u);
      return true;
    });
  }
});

test('terminates the process on timeout and on abort', async t => {
  const runtime = createOpenCodeRuntime(await protocolBinary(t));
  await assert.rejects(runtime.run(context, { agentKey: 'opencode', prompt: 'timeout', timeoutMs: 1000 }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_TIMEOUT');
  const signal = AbortSignal.timeout(500);
  await assert.rejects(runtime.run({ ...context, signal }, { agentKey: 'opencode', prompt: 'timeout' }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_CANCELLED');
});


test('configured model bindings are opaque and rejected when the provider snapshot changes',async t=>{
 const options=await protocolBinary(t),runtime=createOpenCodeRuntime(options);
 assert.match(runtime.modelBinding!,/^opencode-config:[a-f0-9]{64}$/);
 assert.ok(!runtime.modelBinding!.includes('fixture-only'));
 const configuration=JSON.parse(await readFile(options.configPath,'utf8'));
 configuration.providers.local.settings.apiKey='second-fixture-key';
 await writeFile(options.configPath,JSON.stringify(configuration));
 const changed=createOpenCodeRuntime(options);assert.notEqual(runtime.modelBinding,changed.modelBinding);
 await assert.rejects(changed.run(context,{agentKey:'opencode',prompt:'unused',model:runtime.modelBinding}),
  error=>error instanceof ApplicationError&&error.definition.code==='AGENT_RUNTIME_MODEL_CHANGED');
});

test('diagnosis tool sessions reach the CLI at one hour and reject larger budgets', async t => {
  const options = await fixture(t);
  const marker = join(options.root, 'started');
  const binary = join(options.root, 'opencode');
  await writeFile(binary, `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started');
process.exit(1);`, { mode: 0o700 });
  const runtime = createOpenCodeRuntime({ ...options, binary });
  const input = { agentKey: runtime.key, prompt: 'Review the trace', tools: [
    { name: 'verify', description: 'Verify diagnosis', async invoke() { return { output: true }; } },
  ] };
  await assert.rejects(runtime.run(context, { ...input, timeoutMs: 3_600_001 }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_INPUT_INVALID');
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  const analyzer = createTraceDiagnosisAnalyzer({ runtime, logger: { log() {} }, instanceId: 'hour-budget' });
  const phases: string[] = [];
  await assert.rejects(analyzer.analyze(context, { traceId, spans, anchors: [],
    publish: async phase => { phases.push(phase); },
  }));
  assert.deepEqual(phases.slice(0, 2), ['prepare', 'profile']);
  assert.equal(await readFile(marker, 'utf8'), 'started');
});

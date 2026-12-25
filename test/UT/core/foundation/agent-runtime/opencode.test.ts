import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createTraceDiagnosisAnalyzer } from '../../../../../extensions/diagnosis/analyzers/diagnosis';
import { spans, traceId } from '../../../../support/diagnosis/pr711-model';
import { createAgentRuntime } from '../../../../../packages/core/foundation/agent-runtime/application/agent-runtime';
import { createRuntimeCapacity } from '../../../../../packages/core/foundation/agent-runtime/application/concurrency-control';
import { createOpenCodeProvider } from '../../../../../packages/core/foundation/agent-runtime/adapters/opencode';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

function configured(options: Parameters<typeof createOpenCodeProvider>[0] & { maxConcurrency?: number }) {
  return createAgentRuntime(createOpenCodeProvider(options), { capacity: createRuntimeCapacity(options.maxConcurrency) });
}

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

async function protocolBinary(t: TestContext, response: 'normal' | 'truncated' | 'foreign' = 'normal') {
  const options = await fixture(t);
  const binary = join(options.root, 'opencode');
  await writeFile(binary, `#!${process.execPath}
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');
const config = JSON.parse(readFileSync(process.env.OPENCODE_CONFIG, 'utf8'));
const args = process.argv.slice(2);
assert.equal(process.env.PLATFORM_BOOTSTRAP_TOKEN, undefined);
assert.equal(process.env.INSIGHT_RUNTIME_PLATFORM_SECRET, undefined);
assert.notEqual(process.env.HOME, ${JSON.stringify(options.root)});
assert.ok(resolve(process.cwd(), '..') === process.env.HOME);
assert.deepEqual(config.permissions, [{ action: '*', resource: '*', effect: 'deny' }]);
assert.deepEqual(config.agents.build.permissions, config.permissions);
assert.deepEqual(config.plugins, []);
assert.deepEqual(config.policies, ['mcp.use', 'skill.use', 'plugin.use'].map(action => ({ action, resource: '*', effect: 'deny' })),
  'Block external extensions without blocking the selected provider');
assert.deepEqual(config.mcp, { servers: {} });
const provider = Object.keys(config.providers).join();
if (provider === 'platform') {
  assert.deepEqual(config.providers.platform.settings, { baseURL: 'http://127.0.0.1:8080/v1', headers: { 'X-Custom': 'sample' } });
} else assert.equal(provider, 'local');
if (args[0] === 'api') {
  assert.deepEqual(args, ['api', '--standalone', 'config.get']);
  const response = ${JSON.stringify(response)};
  const marker = resolve(process.env.HOME, 'checked');
  if (response !== 'normal' && !require('node:fs').existsSync(marker)) {
    writeFileSync(marker, '1');
    console.log(response === 'truncated' ? '[{"type":"document"' : '[{"type":"document","path":"/foreign"}]');
  } else {
    const document = JSON.stringify([{type:'document',path:process.env.OPENCODE_CONFIG,info:config}]);
    if (response === 'truncated') {
      const output = require('node:fs').fstatSync(1);
      assert.equal(output.nlink, 0);
      assert.equal(output.mode & 0o777, 0o600);
      const large = document.replace('fixture-only', 'x'.repeat(120000));
      process.stdout.write(output.isFile() ? large : large.slice(0, 32768));
    } else console.log(document);
  }
} else {
  assert.deepEqual(args, ['run', '--standalone', '--format', 'json', '--model', provider + '/test', '--agent', 'build', '--title', 'Evaluation case']);
  assert.deepEqual(readdirSync(process.cwd()), []);
  writeFileSync(${JSON.stringify(join(options.root, 'cwd'))}, process.cwd());
  const prompt = readFileSync(0, 'utf8');
  if (prompt === 'timeout') {
    setInterval(() => {}, 60_000);
  } else if (prompt === 'too-big') {
    process.stdout.write('x'.repeat(2 * 1024 * 1024));
  } else {
    const event = (type, part, sessionID = 'session') => console.log(JSON.stringify({ type, sessionID, part: { messageID: 'msg', ...part } }));
    if (prompt === 'registered') event('step_finish', { messageID: 'previous', reason: 'tool-calls' });
    else event('step_start', {});
    event('text', { type: 'text', text: ' fixture answer ', time: prompt === 'unfinished' ? {} : { end: 123 } });
    if (prompt === 'provider-error') event('error', { message: 'SENSITIVE_PROVIDER_DETAIL' });
    if (prompt !== 'unfinished' && prompt !== 'registered') event('step_finish', { reason: prompt === 'length' ? 'length' : 'stop' },
      prompt === 'mixed-session' ? 'other-session' : undefined);
  }
}
`, { mode: 0o700 });
  return { ...options, binary };
}

test('runs a standalone process with isolated config and preserves the assistant text and session ID', async t => {
  const options = await protocolBinary(t, 'truncated');
  const original = process.env.INSIGHT_RUNTIME_PLATFORM_SECRET;
  process.env.INSIGHT_RUNTIME_PLATFORM_SECRET = 'platform-credential';
  t.after(() => {
    if (original === undefined) delete process.env.INSIGHT_RUNTIME_PLATFORM_SECRET;
    else process.env.INSIGHT_RUNTIME_PLATFORM_SECRET = original;
  });
  const runtime = configured(options);
  const { sessionId, ...result } = await runtime.run(context, { agentKey: 'opencode', prompt: '--auto' });
  assert.equal(sessionId, 'session');
  assert.deepEqual(result, { text: ' fixture answer ', artifacts: [] });
  const cwd = await readFile(join(options.root, 'cwd'), 'utf8');
  await assert.rejects(readdir(cwd), { code: 'ENOENT' });
});

test('OpenCode prefers the configured CA and scopes legacy TLS settings to Skill candidate generation', async t => {
  const options = await fixture(t);
  const binary = join(options.root, 'opencode');
  await writeFile(binary, `#!${process.execPath}
const assert = require('node:assert/strict');
assert.equal(process.env.INSIGHT_RUNTIME_PLATFORM_SECRET, undefined);
if (process.argv[2] === 'api') {
  console.log(JSON.stringify([{ type: 'document', path: process.env.OPENCODE_CONFIG }]));
} else {
  console.log(JSON.stringify({ type: 'text', sessionID: 'session', part: {
    messageID: 'msg', type: 'text', time: { end: 1 },
    text: JSON.stringify({ ca: process.env.NODE_EXTRA_CA_CERTS, tls: process.env.NODE_TLS_REJECT_UNAUTHORIZED }),
  } }));
}
`, { mode: 0o700 });
  const runtime = configured({ ...options, binary });
  const original = process.env;
  process.env = { ...original, INSIGHT_RUNTIME_PLATFORM_SECRET: 'platform-credential' };
  t.after(() => { process.env = original; });
  delete process.env.NODE_EXTRA_CA_CERTS;
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  const workspace = { prompt: 'Optimize', files: { 'SKILL.md': 'original' }, writable: ['SKILL.md'], async onTool() {} };
  const optimize = () => runtime.runWorkspace(context, { ...workspace, purpose: 'skill-optimization' });
  const ordinary = () => runtime.run(context, { agentKey: 'opencode', prompt: 'Optimize' });
  const settings = async (result: Promise<{ text: string }>) => JSON.parse((await result).text);
  assert.deepEqual(await settings(optimize()), {});
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  assert.deepEqual(await settings(optimize()), { tls: '0' });
  assert.deepEqual(await settings(ordinary()), {});
  assert.deepEqual(await settings(runtime.runWorkspace(context, workspace)), {});
  assert.deepEqual(await settings(runtime.runWorkspace(context, { ...workspace, writable: [] })), {});

  const ca = 'certs/enterprise.pem';
  process.env.NODE_EXTRA_CA_CERTS = ca;
  assert.deepEqual(await settings(optimize()), { ca: resolve(ca) });
  assert.deepEqual(await settings(ordinary()), { ca: resolve(ca) });
  assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
  process.env.NODE_EXTRA_CA_CERTS = '';
  assert.deepEqual(await settings(optimize()), {});
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_EXTRA_CA_CERTS = join(options.root, 'ca.pem');
  assert.deepEqual(await settings(optimize()), { ca: process.env.NODE_EXTRA_CA_CERTS });
  delete process.env.NODE_EXTRA_CA_CERTS;
  for (const value of ['1', 'invalid']) {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = value;
    assert.deepEqual(await settings(optimize()), {});
  }
});

test('fails on malformed or unfinished runs without publishing partial text or provider details', async t => {
  const foreign = configured(await protocolBinary(t, 'foreign'));
  await assert.rejects(foreign.run(context, { agentKey: 'opencode', prompt: 'unused' }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_ISOLATION_UNAVAILABLE');
  const runtime = configured(await protocolBinary(t));
  for (const prompt of ['unfinished', 'provider-error', 'length', 'mixed-session', 'too-big']) {
    await assert.rejects(runtime.run(context, { agentKey: 'opencode', prompt }), error => {
      assert.match(String(error), /OpenCode/);
      assert.doesNotMatch(String(error), /SENSITIVE_PROVIDER_DETAIL|fixture answer/u);
      return true;
    });
  }
});

test('terminates the process on timeout and on abort', async t => {
  const options = await protocolBinary(t);
  assert.throws(() => configured({ ...options, maxConcurrency: 0 }), ApplicationError);
  const runtime = configured({ ...options, maxConcurrency: 1 });
  const timedOut = assert.rejects(runtime.run(context, { agentKey: 'opencode', prompt: 'timeout', timeoutMs: 1000 }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_TIMEOUT');
  const next = runtime.run(context, { agentKey: 'opencode', prompt: 'registered', timeoutMs: 1000 });
  await timedOut;
  assert.equal((await next).sessionId, 'session');
  const signal = AbortSignal.timeout(500);
  await assert.rejects(runtime.run({ ...context, signal }, { agentKey: 'opencode', prompt: 'timeout' }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_CANCELLED');
});

test('one OpenCode runtime shares two slots across users and workspaces and skips cancelled waiters', async () => {
  const started: string[] = [];
  const release: (() => void)[] = [];
  const runtime = createAgentRuntime(createOpenCodeProvider({ binary: '/unused' }), { capacity: createRuntimeCapacity(), models: {
    async resolveRuntimeModel(scope) {
      started.push(scope.requestId);
      await new Promise<void>(resolve => release.push(resolve));
      return undefined;
    },
  } });
  const missingModel = (error: unknown) => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_MODEL_REQUIRED';
  const input = { agentKey: 'opencode', prompt: 'test' };
  const run = (requestId: string, signal?: AbortSignal) => runtime.run({ ...context, requestId, signal }, input);
  const first = assert.rejects(run('first'), missingModel);
  const workspace = assert.rejects(runtime.runWorkspace({ ...context, requestId: 'workspace', principalId: 'other' },
    { prompt: 'test', files: {}, writable: ['SKILL.md'], async onTool() {} }), missingModel);
  const controller = new AbortController();
  const cancelled = assert.rejects(run('cancelled', controller.signal),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_CANCELLED');
  const third = assert.rejects(run('third'), missingModel);
  const fourth = assert.rejects(run('fourth'), missingModel);
  controller.abort();
  await cancelled;
  assert.deepEqual(started, ['first', 'workspace']);
  release[1]();
  await workspace;
  assert.deepEqual(started, ['first', 'workspace', 'third']);
  release[0]();
  await first;
  assert.deepEqual(started, ['first', 'workspace', 'third', 'fourth']);
  release[2]();
  release[3]();
  await Promise.all([third, fourth]);
});

test('the shared runtime controls admission, cancellation and cleanup independently of the provider', async () => {
  const events: string[] = [];
  const roots: string[] = [];
  const capacity = createRuntimeCapacity(1);
  const controller = new AbortController();
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const make = (key: string, workspace: boolean) => createAgentRuntime({
    key, version: '1', capabilities: { workspace, maximumTimeoutMs: 120000 },
    async initialize(_context, environment) {
      events.push(key + '.init');
      roots.push(environment.root);
      if (key === 'broken') throw new Error('initialization failed');
      return { cwd: environment.cwd, stop: new AbortController() };
    },
    async execute(instance, input, files) {
      events.push(key + '.execute');
      if (input.prompt === 'wait') {
        started();
        await new Promise<void>(resolve => instance.stop.signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      if (input.prompt === 'fail') throw new Error('execution failed');
      if (files) {
        assert.deepEqual(files.paths, ['SKILL.md']);
        assert.equal(await readFile(join(instance.cwd, 'SKILL.md'), 'utf8'), 'before');
        await writeFile(join(instance.cwd, 'SKILL.md'), 'after');
      }
      return { text: 'ok', artifacts: [] };
    },
    cancel(instance) { events.push(key + '.cancel'); instance.stop.abort(); },
    async dispose() { events.push(key + '.dispose'); },
  }, { capacity });

  const first = make('first', false);
  const second = make('second', true);
  const workspace = { prompt: 'edit', files: { 'SKILL.md': 'before' }, writable: ['SKILL.md'], async onTool() {} };
  await assert.rejects(first.runWorkspace(context, workspace),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_UNSUPPORTED');
  const cancelled = assert.rejects(first.run({ ...context, signal: controller.signal }, { agentKey: 'first', prompt: 'wait' }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_CANCELLED');
  await running;
  const next = second.runWorkspace(context, workspace);
  assert.deepEqual(events, ['first.init', 'first.execute']);
  controller.abort();
  await cancelled;
  assert.equal((await next).files['SKILL.md'], 'after');
  assert.deepEqual(events, ['first.init', 'first.execute', 'first.cancel', 'first.dispose',
    'second.init', 'second.execute', 'second.dispose']);
  await assert.rejects(first.run(context, { agentKey: 'first', prompt: 'fail' }), /execution failed/);
  assert.equal(events.at(-1), 'first.dispose');
  await assert.rejects(second.runWorkspace(context, { ...workspace, writable: ['../outside'] }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_INPUT_INVALID');
  assert.equal(roots.length, 3);
  await assert.rejects(make('broken', false).run(context, { agentKey: 'broken', prompt: 'test' }), /initialization failed/);
  assert.equal(events.at(-1), 'broken.init');
  await assert.rejects(first.run(context, { agentKey: 'first', prompt: 'wait', timeoutMs: 500 }),
    error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_TIMEOUT');
  assert.deepEqual(events.slice(-4), ['first.init', 'first.execute', 'first.cancel', 'first.dispose']);
  assert.equal(roots.length, 5);
  for (const root of roots) await assert.rejects(readdir(root), { code: 'ENOENT' });
});

test('configured model bindings are opaque and rejected when the provider snapshot changes',async t=>{
 const options=await protocolBinary(t),runtime=configured(options);
 assert.match(runtime.modelBinding!,/^opencode-config:[a-f0-9]{64}$/);
 assert.ok(!runtime.modelBinding!.includes('fixture-only'));
 const configuration=JSON.parse(await readFile(options.configPath,'utf8'));
 configuration.providers.local.settings.apiKey='second-fixture-key';
 await writeFile(options.configPath,JSON.stringify(configuration));
 const changed=configured(options);assert.notEqual(runtime.modelBinding,changed.modelBinding);
 await assert.rejects(changed.run(context,{agentKey:'opencode',prompt:'unused',model:runtime.modelBinding}),
  error=>error instanceof ApplicationError&&error.definition.code==='AGENT_RUNTIME_MODEL_CHANGED');

 let revision = 'first';
 const registered = createAgentRuntime(createOpenCodeProvider({ binary: options.binary }), { capacity: createRuntimeCapacity(), models: {
   async resolveRuntimeModel(scope) {
     if (scope.principalId !== context.principalId) return undefined;
     return { revision, model: 'test', protocol: 'openai-compatible', baseURL: 'http://127.0.0.1:8080/v1',
       headers: { 'X-Custom': 'sample' } };
   },
 } });
 const model = await registered.bindRuntimeModel!(context);
 const input = { agentKey: 'opencode', model, prompt: 'registered' };
 assert.equal((await registered.run(context, input)).sessionId, 'session');
 await assert.rejects(readdir(await readFile(join(options.root, 'cwd'), 'utf8')), { code: 'ENOENT' });
 revision = 'second';
 await assert.rejects(registered.run(context, input),
   error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_MODEL_CHANGED');
 await assert.rejects(registered.run({ ...context, principalId: 'other' }, { ...input, model: undefined }),
   error => error instanceof ApplicationError && error.definition.code === 'AGENT_RUNTIME_MODEL_REQUIRED');
});

test('diagnosis tool sessions reach the CLI at one hour and reject larger budgets', async t => {
  const options = await fixture(t);
  const original = process.env;
  process.env = { ...original, NODE_TLS_REJECT_UNAUTHORIZED: '0' };
  delete process.env.NODE_EXTRA_CA_CERTS;
  t.after(() => { process.env = original; });
  const marker = join(options.root, 'started');
  const binary = join(options.root, 'opencode');
  await writeFile(binary, `#!${process.execPath}
require('node:assert/strict').equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started');
process.exit(1);`, { mode: 0o700 });
  const runtime = configured({ ...options, binary });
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

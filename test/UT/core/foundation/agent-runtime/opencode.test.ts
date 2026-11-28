import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createOpenCodeRuntime } from '../../../../../packages/core/foundation/agent-runtime/adapters/opencode';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

const context = { requestId: 'request', projectId: 'project', principalId: 'operator' };

async function fixture(t: TestContext, baseURL = 'http://127.0.0.1:8080/v1') {
  const root = await mkdtemp(join(tmpdir(), 'insight-opencode-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, 'config.json');
  await writeFile(configPath, JSON.stringify({
    providers: {
      local: {
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL, apiKey: 'fixture-only' },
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
    const event = (type, part) => console.log(JSON.stringify({ type, sessionID: 'session', part: { messageID: 'msg', ...part } }));
    event('step_start', {});
    event('text', { type: 'text', text: ' fixture answer ' });
    if (prompt === 'provider-error') event('error', { message: 'SENSITIVE_PROVIDER_DETAIL' });
    if (prompt !== 'unfinished') event('step_finish', { reason: prompt === 'length' ? 'length' : 'stop' });
  }
}
`, { mode: 0o700 });
  return { ...options, binary };
}

test('runs a standalone process with isolated config and preserves exact assistant text', async t => {
  const options = await protocolBinary(t);
  const original = process.env.INSIGHT_RUNTIME_PLATFORM_SECRET;
  process.env.INSIGHT_RUNTIME_PLATFORM_SECRET = 'platform-credential';
  t.after(() => {
    if (original === undefined) delete process.env.INSIGHT_RUNTIME_PLATFORM_SECRET;
    else process.env.INSIGHT_RUNTIME_PLATFORM_SECRET = original;
  });
  const runtime = createOpenCodeRuntime(options);
  const result = await runtime.run(context, { agentKey: 'opencode', prompt: '--auto' });
  assert.deepEqual(result, { text: ' fixture answer ', artifacts: [] });
  const cwd = await readFile(join(options.root, 'cwd'), 'utf8');
  await assert.rejects(readdir(cwd), { code: 'ENOENT' });
});

test('fails on malformed or unfinished runs without publishing partial text or provider details', async t => {
  const runtime = createOpenCodeRuntime(await protocolBinary(t));
  for (const prompt of ['unfinished', 'provider-error', 'length', 'too-big']) {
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

test('runs native OpenCode v2 against a local response fixture without enabling tools', {
  skip: !process.env.EXPERIMENT_TEST_OPENCODE_BINARY,
}, async t => {
  const requests: { model: string; tools?: unknown[]; messages?: unknown[] }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(req.url, '/v1/chat/completions');
    requests.push(input);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: 'Native fixture answer' }, null], [{}, 'stop']]) {
      res.write('data: ' + JSON.stringify({
        id: 'native-fixture', object: 'chat.completion.chunk', model: input.model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const options = await fixture(t, `http://127.0.0.1:${address.port}/v1`);
  const runtime = createOpenCodeRuntime({ ...options, binary: process.env.EXPERIMENT_TEST_OPENCODE_BINARY! });
  assert.equal((await runtime.run(context, { agentKey: 'opencode', prompt: 'Return the native fixture answer.' })).text, 'Native fixture answer');
  assert.equal(requests.length, 1);
  assert.ok(requests.some(request => JSON.stringify(request.messages).includes('Return the native fixture answer.')));
  assert.ok(requests.every(request => request.model === 'test' && !request.tools?.length));
});

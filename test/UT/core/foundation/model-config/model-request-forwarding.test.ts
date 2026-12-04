import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createModelConnectionProbe } from '../../../../../packages/core/foundation/model-config/adapters/model-connection-probe';
import { parseOfflineModelRequest } from '../../../../../packages/core/foundation/task-model/task-model-input';

const config = { provider: 'custom', model: 'trusted-model', protocol: 'openai-compatible' as const,
  baseUrl: 'https://supplier.test/v1', testTimeoutMs: 10_000, apiKey: 'server-owned-key' };

test('model forwarding relays SSE incrementally and captures actual usage while pinning the model', async () => {
  const first = 'data: {"choices":[{"delta":{"content":"Yes"}}]}\n\n';
  const second = 'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}\n\ndata: [DONE]\n\n';
  let release!: (controller: ReadableStreamDefaultController<Uint8Array>) => void;
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from(first));
      release = () => { controller.enqueue(Buffer.from(second)); controller.close(); };
    },
  });
  const probe = createModelConnectionProbe(['https://supplier.test'], async (url, init) => {
    assert.equal(String(url), 'https://supplier.test/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer server-owned-key');
    assert.equal(JSON.parse(String(init?.body)).model, 'trusted-model');
    return new Response(source, { headers: { 'content-type': 'text/event-stream' } });
  });
  let captured;
  const output = await probe.forward(config, 'v1/chat/completions', parseOfflineModelRequest({
    model: 'ignored-request-model', messages: [{ role: 'user', content: 'Question?' }], stream: true, max_tokens: 8,
  }), undefined, async result => { captured = result; });
  assert.equal(output.kind, 'stream');
  if (output.kind !== 'stream') return;
  const reader = output.chunks[Symbol.asyncIterator]();
  const { value } = await reader.next();
  assert.equal(Buffer.from(value).toString(), first);
  assert.equal(captured, undefined);
  (release as () => void)();
  assert.equal(Buffer.from((await reader.next()).value).toString(), second);
  assert.equal((await reader.next()).done, true);
  assert.deepEqual(captured, { text: 'Yes', inputTokens: 5, outputTokens: 1, totalTokens: 6 });
});

test('Anthropic forwarding preserves system input, provider usage and configured credentials', async () => {
  const request = parseOfflineModelRequest({
    model: 'client-model', messages: [{ role: 'user', content: 'Check delivery.' }], system: 'Answer concisely.', max_tokens: 32,
  });
  const native = { ...config, protocol: 'anthropic' as const };
  let calls = 0;
  let captured;
  const probe = createModelConnectionProbe(['https://supplier.test'], async (url, init) => {
    assert.equal(String(url), 'https://supplier.test/v1/messages');
    calls++;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-api-key'), 'server-owned-key');
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('anthropic-version'), '2023-06-01');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'trusted-model');
    assert.equal(body.system, 'Answer concisely.');
    return Response.json({ content: [{ type: 'text', text: 'Delivered.' }], usage: { input_tokens: 8, output_tokens: 2 } });
  });
  await assert.rejects(() => probe.forward(native, 'v1/chat/completions', request), /protocol/i);
  assert.equal(calls, 0);
  const reply = await probe.forward(native, 'v1/messages', request, undefined, async result => { captured = result; });
  assert.equal(reply.kind, 'json');
  assert.deepEqual(captured, { text: 'Delivered.', inputTokens: 8, outputTokens: 2, totalTokens: 10 });
  assert.equal(calls, 1);
});

test('model connection probes distinguish their deadline after headers from an invalid provider reply', async () => {
  const stalled = createModelConnectionProbe(['https://supplier.test'], async (_url, init) => new Response(
    new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => {
          controller.error(new DOMException('Body read aborted', 'AbortError'));
        }, { once: true });
      },
    }),
  ));
  await Promise.all([
    assert.rejects(stalled.test({ ...config, testTimeoutMs: 20 }),
      error => error instanceof ApplicationError && error.definition.code === 'MODEL_CONNECTION_TIMEOUT'),
    delay(50),
  ]);
  const invalid = createModelConnectionProbe(['https://supplier.test'], async () => new Response(null, { status: 401 }));
  await assert.rejects(invalid.test(config), error => error instanceof ApplicationError && error.definition.code === 'MODEL_CONNECTION_FAILED');
});

test('a model deadline survives garbage collection when the caller supplies a cancellation signal', () => {
  const result = spawnSync(process.execPath, ['--expose-gc', '--import', 'tsx', '-e', `
    const assert = require('node:assert/strict');
    const { setTimeout: delay } = require('node:timers/promises');
    const { createModelConnectionProbe } = require('./packages/core/foundation/model-config/adapters/model-connection-probe.ts');
    let requestSignal;
    const probe = createModelConnectionProbe(['https://fixture.test'], (_url, { signal }) => {
      requestSignal = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const caller = new AbortController();
    const config = { provider: 'custom', protocol: 'openai-compatible', baseUrl: 'https://fixture.test', model: 'fixture', testTimeoutMs: 125 };
    Promise.race([
      assert.rejects(probe.complete(config, 'fixture prompt', caller.signal),
        error => error.definition?.code === 'MODEL_COMPLETION_FAILED')
        .then(() => assert.equal(requestSignal?.reason?.name, 'TimeoutError')),
      (async () => {
        for (let count = 0; count < 12; count++) { await delay(20); global.gc(); }
        await delay(125);
        throw new Error('The model deadline did not abort the request');
      })(),
    ]).catch(error => { console.error(error); process.exitCode = 1; });
  `], { encoding: 'utf-8', timeout: 5_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

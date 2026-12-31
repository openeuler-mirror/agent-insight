import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createModelConnectionProbe } from '../../../../../packages/core/foundation/model-config/adapters/model-connection-probe';
import { modelRequestByteLimit, parseModelForwardRequest } from '../../../../../packages/core/foundation/model-config/model-configuration-input';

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
  const probe = createModelConnectionProbe(async (url, init) => {
    assert.equal(String(url), 'https://supplier.test/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer server-owned-key');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'trusted-model');
    assert.ok(!Object.hasOwn(body, 'max_tokens') && !Object.hasOwn(body, 'max_completion_tokens'));
    return new Response(source, { headers: { 'content-type': 'text/event-stream' } });
  });
  let captured;
  const output = await probe.forward(config, 'v1/chat/completions', parseModelForwardRequest({
    model: 'ignored-request-model', messages: [{ role: 'user', content: 'Question?' }], stream: true,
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

test('server-designated diagnosis calls can forward larger multi-agent transcripts', async () => {
  let sent = 0;
  const probe = createModelConnectionProbe(async () => {
    sent++;
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  });
  const forward = (length: number, operation?: string) => probe.forward(config, 'v1/chat/completions',
    parseModelForwardRequest({ operation: 'diagnosis', messages: [{ role: 'user', content: '诊'.repeat(length) }] }),
    undefined, undefined, { operation });
  await assert.rejects(() => forward(90_000), /exceeds/);
  await forward(90_000, 'diagnosis');
  await assert.rejects(() => forward(750_000, 'diagnosis'), /exceeds/);
  assert.equal(sent, 1);
});

test('Anthropic forwarding preserves system input, provider usage and configured credentials', async () => {
  const request = parseModelForwardRequest({
    model: 'client-model', messages: [{ role: 'user', content: 'Check delivery.' }], system: 'Answer concisely.', max_tokens: 32,
  });
  const native = { ...config, protocol: 'anthropic' as const };
  let calls = 0;
  let captured;
  const probe = createModelConnectionProbe(async (url, init) => {
    assert.equal(String(url), 'https://supplier.test/v1/messages');
    calls++;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-api-key'), 'server-owned-key');
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('anthropic-version'), '2023-06-01');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'trusted-model');
    assert.equal(body.system, 'Answer concisely.');
    assert.equal(body.max_tokens, calls === 1 ? 32 : 16_384);
    return Response.json({ content: [{ type: 'text', text: 'Delivered.' }], usage: { input_tokens: 8, output_tokens: 2 } });
  });
  await assert.rejects(() => probe.forward(native, 'v1/chat/completions', request), /protocol/i);
  assert.equal(calls, 0);
  const reply = await probe.forward(native, 'v1/messages', request, undefined, async result => { captured = result; });
  assert.equal(reply.kind, 'json');
  assert.deepEqual(captured, { text: 'Delivered.', inputTokens: 8, outputTokens: 2, totalTokens: 10 });
  assert.equal(calls, 1);
  await probe.forward(native, 'v1/messages', parseModelForwardRequest({ ...request.payload, max_tokens: undefined }));
  assert.equal(calls, 2);
});

test('model connection probes distinguish their deadline after headers from an invalid provider reply', async () => {
  const stalled = createModelConnectionProbe(async (_url, init) => new Response(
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
  const invalid = createModelConnectionProbe(async () => new Response(null, { status: 401 }));
  await assert.rejects(invalid.test(config), error => error instanceof ApplicationError && error.definition.code === 'MODEL_CONNECTION_FAILED');
});

test('a model deadline survives garbage collection when the caller supplies a cancellation signal', () => {
  const result = spawnSync(process.execPath, ['--expose-gc', '--import', 'tsx', '-e', `
    const assert = require('node:assert/strict');
    const { setTimeout: delay } = require('node:timers/promises');
    const { createModelConnectionProbe } = require('./packages/core/foundation/model-config/adapters/model-connection-probe.ts');
    let requestSignal;
    const probe = createModelConnectionProbe((_url, { signal }) => {
      requestSignal = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const caller = new AbortController();
    const config = { provider: 'custom', protocol: 'openai-compatible', baseUrl: 'https://fixture.test', model: 'fixture', testTimeoutMs: 125 };
    Promise.race([
      assert.rejects(probe.complete(config, 'fixture prompt', caller.signal, {timeoutMs:125}),
        error => error.definition?.code === 'MODEL_COMPLETION_TIMEOUT')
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

test('connection-test limits do not truncate business generation', async () => {
  const requests: Record<string, unknown>[] = [];
  const probe = createModelConnectionProbe(async (_url, init) => {
    await delay(15);
    assert.equal(init?.signal?.aborted, false);
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] });
  });
  const tinyTest = { ...config, testTimeoutMs: 1 };
  assert.equal(await probe.complete(tinyTest, 'Return JSON.'), '{"ok":true}');
  assert.ok(!Object.hasOwn(requests[0], 'max_tokens'));
  const legacy = { ...tinyTest, maxOutputTokens: 12_288 };
  await probe.complete({ ...legacy, model: 'GLM-5.3-Flash' }, 'Choose one tool.', undefined,
    { maxOutputTokens: 16_384, timeoutMs: 1000, json: true });
  await probe.complete(legacy, 'Choose one tool.', undefined);
  assert.equal(requests[1].max_tokens, 16_384);
  assert.equal(requests[1].reasoning_effort, undefined);
  assert.deepEqual(requests[1].response_format, { type: 'json_object' });
  assert.ok(!Object.hasOwn(requests[2], 'max_tokens'));
  assert.equal(requests[2].reasoning_effort, undefined);
  await probe.complete(legacy, 'Shorter answer.', undefined, { maxOutputTokens: 100 });
  assert.equal(requests[3].max_tokens, 100);

  await probe.complete({ ...tinyTest, model: 'GLM-5.3-Flash' }, 'Choose one tool.', undefined,
    { maxOutputTokens: 16_384, timeoutMs: 1000, json: true });
  await probe.complete(tinyTest, 'Choose one tool.', undefined);
  await probe.complete(tinyTest, 'Score this case.', undefined, { system: 'Rubric' });
  await probe.complete(tinyTest, 'Score the Skill.', undefined, { json: true });
  await probe.complete(tinyTest, 'Score this case.', undefined, { maxOutputTokens: 6000 });
  const anthropic = createModelConnectionProbe(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"ok":true}' }] });
  });
  await anthropic.complete({ ...tinyTest, protocol: 'anthropic' }, 'Score this case.');
  assert.equal(requests[4].max_tokens, 16_384);
  assert.equal(requests[4].reasoning_effort, undefined);
  assert.deepEqual(requests[4].response_format, { type: 'json_object' });
  assert.equal(requests[5].reasoning_effort, undefined);
  assert.ok(!Object.hasOwn(requests[5], 'max_tokens'));
  assert.ok(!Object.hasOwn(requests[6], 'max_tokens'));
  assert.deepEqual(requests[6].messages, [{ role: 'system', content: 'Rubric' }, { role: 'user', content: 'Score this case.' }]);
  assert.ok(!Object.hasOwn(requests[7], 'max_tokens'));
  assert.deepEqual(requests[7].response_format, { type: 'json_object' });
  assert.equal(requests[8].max_tokens, 6000);
  assert.equal(requests[9].max_tokens, 16_384);
  await anthropic.complete({ ...tinyTest, protocol: 'anthropic', maxTokens: 24_576 }, 'Longer answer.');
  assert.equal(requests.at(-1)?.max_tokens, 24_576);
  const custom = { ...legacy, maxTokens: 8192 };
  for (const [requested, expected] of [[undefined, 8192], [16384, 8192], [2048, 2048]] as const) {
    await probe.complete(custom, 'Generate.', undefined, { maxOutputTokens: requested });
    assert.equal(requests.at(-1)?.max_tokens, expected);
  }
  await probe.complete(legacy, 'Score this case.');
  assert.ok(!Object.hasOwn(requests.at(-1)!, 'max_tokens'));
  for (const maxOutputTokens of [0, 1.5, 32769]) {
    await assert.rejects(probe.complete(config, 'Invalid limit', undefined, { maxOutputTokens }),
      error => error instanceof ApplicationError && error.definition.code === 'MODEL_COMPLETION_OPTIONS_INVALID');
  }
});

test('static reviews request direct JSON only from supported official DeepSeek endpoints and use the provider limit', async () => {
  const requests: Record<string, unknown>[] = [];
  const probe = createModelConnectionProbe(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
  });
  const deepseek = { ...config, provider: 'deepseek-official', model: 'deepseek-v4-flash', baseUrl: undefined };
  const review = { json: true, preferDirectResponse: true };
  await probe.complete(deepseek, 'Review', undefined, review);
  await probe.complete({ ...deepseek, model: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/v1/' }, 'Retest', undefined, review);
  for (const body of requests) {
    assert.deepEqual(body.thinking, { type: 'disabled' });
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.ok(!Object.hasOwn(body, 'max_tokens'));
  }
  await probe.complete(deepseek, 'Other task', undefined, { json: true });
  await probe.complete({ ...deepseek, model: 'another-model' }, 'Review', undefined, review);
  await probe.complete({ ...deepseek, baseUrl: config.baseUrl }, 'Review', undefined, review);
  await probe.complete({ ...config, model: deepseek.model }, 'Review', undefined, review);
  assert.ok(requests.slice(2).every(body => !('thinking' in body)));
});

test('generation errors distinguish upstream rejection from token truncation without exposing provider bodies', async () => {
  const observations: import('../../../../../packages/core/foundation/model-config/model-configuration-service').ModelUsage[] = [];
  const truncated = createModelConnectionProbe(async () => Response.json({
    choices: [{ finish_reason: 'length', message: { content: 'partial' } }],
    usage: { prompt_tokens: 135, completion_tokens: 8123, completion_tokens_details: { reasoning_tokens: 7900 } },
  }));
  for (const maxOutputTokens of [8192, 16384, 32768]) {
    await assert.rejects(truncated.complete(config, 'Generate.', undefined,
      { maxOutputTokens, onUsage: usage => observations.push(usage) }), error =>
      error instanceof ApplicationError && error.definition.code === 'MODEL_COMPLETION_TRUNCATED');
    const usage = observations.at(-1)!;
    assert.equal(usage.maxOutputTokens, maxOutputTokens);
    assert.equal(usage.reasoningTokens, 7900);
    assert.equal(usage.totalTokens, undefined);
    assert.equal(usage.result, 'truncated');
    assert.equal(usage.finishReason, 'length');
    assert.doesNotMatch(JSON.stringify(usage), /partial|Generate|server-owned-key/);
  }
  const anthropic = createModelConnectionProbe(async () => Response.json({ stop_reason: 'max_tokens',
    content: [{ type: 'text', text: 'partial' }] }));
  await assert.rejects(anthropic.complete({ ...config, protocol: 'anthropic' }, 'Generate.', undefined,
    { onUsage: usage => observations.push(usage) }), /stopped before/);
  assert.equal(observations.at(-1)?.outputTokens, undefined);
  assert.equal(observations.at(-1)?.finishReason, 'max_tokens');
  await assert.rejects(truncated.complete(config, 'Generate.'), error =>
    error instanceof ApplicationError && error.definition.code === 'MODEL_COMPLETION_TRUNCATED' && !error.definition.retryable);
  await assert.rejects(truncated.complete(config, 'Score this case.', undefined, { retryOnTruncation: true }), error =>
    error instanceof ApplicationError && error.definition.code === 'MODEL_COMPLETION_TRUNCATED' && error.definition.retryable);
  const denied = createModelConnectionProbe(async () => new Response('private upstream details', { status: 503 }));
  await assert.rejects(denied.complete(config, 'Generate.'), error => error instanceof ApplicationError &&
    error.definition.code === 'MODEL_UPSTREAM_HTTP_ERROR' && /503/.test(error.message) && !error.message.includes('private'));
  const malformed = createModelConnectionProbe(async () => new Response('not JSON'));
  await assert.rejects(malformed.complete(config, 'Generate.', undefined, { onUsage: usage => observations.push(usage) }),
    error => error instanceof ApplicationError && error.definition.code === 'MODEL_COMPLETION_INVALID_RESPONSE');
  assert.equal(observations.at(-1)?.failureCode, 'MODEL_COMPLETION_INVALID_RESPONSE');
  const network = createModelConnectionProbe(async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }); });
  await assert.rejects(network.complete(config, 'Generate.', undefined, { onUsage: usage => observations.push(usage) }),
    error => error instanceof ApplicationError && error.definition.code === 'MODEL_COMPLETION_TRANSPORT_ERROR' && error.definition.retryable);
  assert.equal(observations.at(-1)?.transportCode, 'ECONNRESET');
  assert.equal(observations.at(-1)?.failureCode, 'MODEL_COMPLETION_TRANSPORT_ERROR');
  const empty = createModelConnectionProbe(async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '' } }] }));
  await assert.rejects(empty.complete(config, 'Generate.', undefined, { onUsage: usage => observations.push(usage) }),
    error => error instanceof ApplicationError && error.definition.code === 'MODEL_COMPLETION_EMPTY_RESPONSE');
  assert.equal(observations.at(-1)?.finishReason, 'stop');
});

test('ordinary model calls do not infer reasoning or inject gateway fields, and explicit forwarded fields remain intact', async () => {
  const bodies: Record<string, unknown>[] = [];
  const probe = createModelConnectionProbe(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]});
  });
  for (const model of ['GLM-5.3-Flash','arbitrary-alias']) {
    await probe.complete({...config,model},'Pick a tool.');
    await probe.complete({...config,model,baseUrl:'https://direct.test/v1'},'Pick a tool.');
  }
  assert.ok(bodies.every(body=>body.reasoning_effort===undefined && body.allowed_openai_params===undefined));
  await probe.forward(config,'v1/chat/completions',parseModelForwardRequest({
    messages:[{role:'user',content:'Question'}],reasoning_effort:'caller-value',allowed_openai_params:['tools'],
  }));
  assert.equal(bodies.at(-1)?.reasoning_effort,'caller-value');
  assert.deepEqual(bodies.at(-1)?.allowed_openai_params,['tools']);
  assert.ok(!Object.hasOwn(bodies.at(-1)!, 'max_tokens'));

  const messages = [{ role: 'system', content: 'rubric' }, { role: 'user', content: 'Shipped' }];
  const input = { inputTokens: 10, stream: false, includeUsage: false,
    payload: { messages, temperature: 0, top_p: 1, stream: false, seed: 42 } };
  const limits: (number | undefined)[] = [];
  const observe = { onUsage: (usage: { maxOutputTokens?: number }) => limits.push(usage.maxOutputTokens) };
  const legacy = { ...config, maxOutputTokens: 8192 };
  await probe.forward(legacy, 'v1/chat/completions', input, undefined, undefined, observe);
  assert.deepEqual(bodies.at(-1), { ...input.payload, model: config.model });
  await probe.forward(config, 'v1/chat/completions', input, undefined, undefined, observe);
  assert.deepEqual(limits, [undefined, undefined]);
  assert.deepEqual(bodies.at(-1), { ...input.payload, model: config.model });
  await probe.forward(config, 'v1/chat/completions', { ...input, payload: { ...input.payload, max_tokens: 128 } });
  assert.equal(bodies.at(-1)?.max_tokens, 128);
});

test('forwarding honors explicit token fields and business budgets without imposing an implicit OpenAI cap',async()=>{
 const requests:Record<string,unknown>[]=[];
 const probe=createModelConnectionProbe(async(_url,init)=>{
  requests.push(JSON.parse(String(init?.body)));
  return Response.json({choices:[{finish_reason:'stop',message:{content:'Done'}}]});
 });
 const native={inputTokens:0,stream:false,includeUsage:true,payload:{messages:[{role:'system',content:'Use tools.'},{role:'user',content:'Task.'}],max_tokens:16384}};

 await probe.forward(config,'v1/chat/completions',native,undefined,undefined,{maxOutputTokens:16384,timeoutMs:300000});
 assert.equal(requests[0].max_tokens,16384);assert.equal((requests[0].messages as {role:string}[])[0].role,'system');
 assert.equal(requests[0].reasoning_effort,undefined);assert.equal(requests[0].allowed_openai_params,undefined);
 const legacy = { ...config, maxOutputTokens: 32_768 };
 const implicit = parseModelForwardRequest({ messages: [{ role: 'user', content: 'Question' }] });
 await probe.forward(legacy, 'v1/chat/completions', implicit);
 assert.ok(!Object.hasOwn(requests[1], 'max_tokens'));
 const budget = { maxOutputTokens: 20_000 };
 await probe.forward(legacy, 'v1/chat/completions', implicit, undefined, undefined, budget);
 assert.equal(requests[2].max_tokens, 20_000);
 await probe.forward(legacy, 'v1/chat/completions', native, undefined, undefined, budget);
 assert.equal(requests[3].max_tokens, 16_384);
 for (const field of ['max_tokens', 'max_completion_tokens']) {
   const explicit = { ...implicit, payload: { ...implicit.payload, [field]: 16_384 } };
   await probe.forward(config, 'v1/chat/completions', explicit);
   assert.deepEqual(requests.at(-1), { ...explicit.payload, model: config.model });
   await probe.forward({ ...config, maxTokens: 8192 }, 'v1/chat/completions', explicit);
   assert.deepEqual(requests.at(-1), { ...explicit.payload, [field]: 8192, model: config.model });
   for (const value of [0, null, 32_769]) {
     await assert.rejects(probe.forward(config, 'v1/chat/completions',
       { ...implicit, payload: { ...implicit.payload, [field]: value } }),
       error => error instanceof ApplicationError && error.definition.code === 'MODEL_PROXY_REQUEST_INVALID');
   }
   const excessive = { ...implicit, payload: { ...implicit.payload, [field]: 20_001 } };
   await assert.rejects(probe.forward(legacy, 'v1/chat/completions', excessive, undefined, undefined, budget),
     error => error instanceof ApplicationError && error.definition.code === 'MODEL_PROXY_REQUEST_INVALID');
 }
 await assert.rejects(probe.forward(config, 'v1/chat/completions',
   { ...implicit, payload: { ...implicit.payload, max_tokens: 8, max_completion_tokens: 8 } }),
   error => error instanceof ApplicationError && error.definition.code === 'MODEL_PROXY_REQUEST_INVALID');
 assert.equal(requests.length, 8);
});

test('diagnosis and evaluator requests admit 2 MiB while ordinary proxy requests retain 256 KiB', async () => {
  const bodies: number[] = [];
  const probe = createModelConnectionProbe(async (_url, init) => {
    bodies.push(Buffer.byteLength(String(init?.body)));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
  });
  const requestAt = (bytes: number) => {
    const base = Buffer.byteLength(JSON.stringify({ messages: [{ role: 'user', content: '' }], model: config.model }));
    return parseModelForwardRequest({ messages: [{ role: 'user', content: 'a'.repeat(bytes - base) }] });
  };
  const replay = async (bytes: number, operation: string) => {
    await probe.forward(config, 'v1/chat/completions', requestAt(bytes), undefined, undefined, { operation });
  };
  const rejected = (bytes: number, limit: number) => (error: unknown) =>
    error instanceof ApplicationError && error.definition.code === 'MODEL_PROXY_REQUEST_INVALID' &&
    error.message.includes(bytes + '-byte') && error.message.includes(limit + '-byte');

  const diagnostic = modelRequestByteLimit('diagnosis');
  assert.equal(diagnostic, modelRequestByteLimit('experiment-judge'));
  assert.equal(diagnostic, 2 * 1024 * 1024);
  for (const operation of ['diagnosis', 'experiment-judge']) {
    await replay(diagnostic, operation);
    assert.equal(bodies.at(-1), diagnostic);
    await assert.rejects(replay(diagnostic + 1, operation), rejected(diagnostic + 1, diagnostic));
  }
  const ordinary = modelRequestByteLimit('model');
  assert.equal(ordinary, 256 * 1024);
  await replay(ordinary, 'model');
  assert.equal(bodies.at(-1), ordinary);
  await assert.rejects(replay(ordinary + 1, 'model'), rejected(ordinary + 1, ordinary));
});

test('native streaming model deadlines retain the generation timeout code',async()=>{
 const probe=createModelConnectionProbe(async(_url,init)=>{
  assert.equal(JSON.parse(String(init?.body)).max_tokens, 8);
  return new Response(new ReadableStream<Uint8Array>({start(controller){
   init!.signal!.addEventListener('abort',()=>controller.error(init!.signal!.reason),{once:true});
  }}),{headers:{'content-type':'text/event-stream'}});
 });
 const request={inputTokens:0,stream:true,includeUsage:true,payload:{messages:[{role:'user',content:'Task'}],stream:true,max_tokens:8}};
 const reply=await probe.forward(config,'v1/chat/completions',request,undefined,undefined,{timeoutMs:20});
 assert.equal(reply.kind,'stream');
 if(reply.kind!=='stream')return;
 // Keep the test alive while the production deadline's unref'ed timer runs.
 const keepAlive=setTimeout(()=>{},1000);
 try{await assert.rejects(async()=>{for await(const _ of reply.chunks){}},error=>error instanceof ApplicationError&&error.definition.code==='MODEL_COMPLETION_TIMEOUT');}
 finally{clearTimeout(keepAlive);}
});

test('sends ordinary evaluator instructions in the provider system role', async () => {
  for (const protocol of ['openai-compatible', 'anthropic'] as const) {
    const probe = createModelConnectionProbe(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      const user = { role: 'user', content: 'rendered case' };
      if (protocol === 'anthropic') {
        assert.equal(body.system, 'rubric');
        assert.deepEqual(body.messages, [user]);
        return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] });
      }
      assert.deepEqual(body.messages, [{ role: 'system', content: 'rubric' }, user]);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
    });
    assert.equal(await probe.complete({ ...config, protocol }, 'rendered case', undefined, { system: 'rubric' }), 'ok');
  }
});

/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenAI } from 'openai';
import { MockAgent, ProxyAgent } from 'undici';
import { probeModelConnection, classifyModelTestError } from '../src/lib/server/model-connection-test';
import { resolveModelTestTimeoutMs, formatModelTestResult } from '../src/lib/shared/model-connection-test';
import { GET as getSettings } from '../src/app/api/eval/settings/route';
import { POST } from '../src/app/api/eval/settings/test/route';
import { db } from '../src/lib/storage/prisma';
import { getActiveConfig, saveUserSettings, getUserSettings } from '../src/lib/storage/server-config';
import { getModelFetch } from '../src/lib/server/model-fetch';
import { getProvider, resolveCatalogProvider } from '../src/lib/llm-providers';
import { createModel } from '../src/lib/engine/skill-generation/shared/model';
import { resetProxyConfigCache } from '../src/lib/ingest/proxy-config';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const config = { provider: 'custom', baseUrl: 'https://model.test/v1', model: 'test-model' };
const completion = { choices: [{ message: { role: 'assistant', content: 'ok' } }] };
const owner = 'test-only';
let core: Awaited<ReturnType<typeof startIsolatedControlCore>>;

test.before(async () => { core = await startIsolatedControlCore([owner]); });
test.after(async () => { await core?.dispose(); });

function authenticatedRequest(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${core.tokens[owner]}`);
  return new Request(url, { ...init, headers });
}

test('旧配置默认 60 秒，测试超时严格校验数值及上下界', () => {
  assert.equal(resolveModelTestTimeoutMs(undefined), 60_000);
  for (const value of [10_000, 90_000, 300_000]) assert.equal(resolveModelTestTimeoutMs(value), value);
  for (const value of [null, '60000', 0, 9999, 300001, Infinity, NaN, 10000.5]) {
    assert.throws(() => resolveModelTestTimeoutMs(value));
  }
});

test('测试 API 在调用模型前拒绝非法超时', async () => {
  const response = await POST(authenticatedRequest('http://localhost/api/eval/settings/test', {
    method: 'POST', body: JSON.stringify({ ...config, testTimeoutMs: '90000' }),
  }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'invalid_request');
});

test('模型超时随设置保存并回读，非法值不会落库', async t => {
  let settingsJson: string | undefined;
  t.mock.method(db, 'findUserSettings', async () => settingsJson ? { settingsJson } : null);
  const write = t.mock.method(db, 'upsertUserSettings', async (_user: string, json: string) => { settingsJson = json; });
  const settings = { activeConfigId: 'timeout-test', configs: [{ ...config, id: 'timeout-test', name: 'Test', apiKey: '', testTimeoutMs: 90000 }] };
  await core.run(owner, async () => {
    await saveUserSettings(owner, settings);
    assert.equal((await getUserSettings(owner)).configs.find(c => c.id === 'timeout-test')?.testTimeoutMs, 90000);
    await assert.rejects(saveUserSettings(owner, { ...settings, configs: [{ ...settings.configs[0], testTimeoutMs: 300001 }] }));
  });
  assert.equal(write.mock.callCount(), 1);
});

test('切换默认模型不会把目录默认值写入设置', async t => {
  const config = { id: 'implicit', name: 'Test', provider: 'xai', apiKey: 'test-only' };
  let settingsJson = JSON.stringify({ activeConfigId: null, configs: [config] });
  t.mock.method(db, 'findUserSettings', async () => ({ settingsJson }));
  t.mock.method(db, 'upsertUserSettings', async (_user: string, json: string) => { settingsJson = json; });

  const response = await getSettings(authenticatedRequest(`http://localhost/api/eval/settings?user=${owner}`));
  assert.equal(response.status, 200);
  const masked = await response.json();
  await core.run(owner, () => saveUserSettings(owner, { ...masked, activeConfigId: config.id }));
  const [saved] = JSON.parse(settingsJson).configs;
  assert.equal(saved.baseUrl, undefined);
  assert.equal(saved.model, undefined);

  const active = await core.run(owner, () => getActiveConfig(owner));
  assert.equal(active?.baseUrl, 'https://api.x.ai/v1');
  assert.equal(active?.model, 'grok-4.7');
});

test('成功请求发送最小推理内容且不自动重试', async () => {
  let calls = 0;
  await probeModelConnection(config, {
    timeoutMs: 1000, signal: new AbortController().signal,
    fetch: async (_url, init) => {
      calls++;
      const body = JSON.parse(init?.body as string);
      assert.equal(body.max_tokens, 128);
      assert.equal(body.model, 'test-model');
      return Response.json(completion);
    },
  });
  assert.equal(calls, 1);
});

test('超时会取消底层传输，且只请求一次', async () => {
  let calls = 0;
  let aborted = false;
  const probe = probeModelConnection(config, {
    timeoutMs: 30, signal: new AbortController().signal,
    fetch: async (_url, init) => {
      calls++;
      return new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    },
  });
  await assert.rejects(probe, { name: 'TimeoutError' });
  assert.equal(aborted, true);
  assert.equal(calls, 1);
});

test('新旧 xAI 配置均走 Grok 的 Chat Completions 端点', async () => {
  const legacyConfig = { provider: 'custom', baseUrl: ' https://api.x.ai/v1/chat/completions/ ', model: 'grok-4.7' };
  assert.equal(resolveCatalogProvider('custom', legacyConfig.baseUrl.trim())?.id, 'xai');
  for (const connection of [{ provider: 'xai' }, legacyConfig, { ...legacyConfig, baseUrl: 'https://api.x.ai/v1/responses' }]) {
    await probeModelConnection({ ...connection, apiKey: 'fake-key' }, {
      timeoutMs: 1000,
      signal: new AbortController().signal,
      fetch: async (url, init) => {
        assert.equal(String(url), 'https://api.x.ai/v1/chat/completions');
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake-key');
        const body = JSON.parse(init?.body as string);
        assert.equal(body.model, 'grok-4.7');
        assert.equal(body.max_tokens, 128);
        return Response.json(completion);
      },
    });
  }
});

test('缺少可用模型名或自定义端点时不会发送请求', async t => {
  const fetch = t.mock.fn(async () => Response.json(completion));
  for (const connection of [
    { provider: 'custom', model: 'test-model' },
    { provider: 'custom', baseUrl: config.baseUrl },
    { provider: 'legacy-gateway', baseUrl: config.baseUrl },
    { provider: 'legacy-gateway', baseUrl: config.baseUrl, model: '  ' },
  ]) {
    await assert.rejects(probeModelConnection(connection, {
      timeoutMs: 1000,
      signal: new AbortController().signal,
      fetch,
    }), error => classifyModelTestError(error).code === 'invalid_request');
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('OpenAI 推理模型探测使用 max_completion_tokens', async () => {
  await probeModelConnection({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-astra' }, {
    timeoutMs: 1000,
    signal: new AbortController().signal,
    fetch: async (url, init) => {
      assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
      const body = JSON.parse(init?.body as string);
      assert.equal(body.model, 'gpt-6-astra');
      assert.equal(body.max_completion_tokens, 128);
      assert.equal('max_tokens' in body, false);
      return Response.json(completion);
    },
  });
});

test('Azure OpenAI 要求填写部署名并将它发给对应资源', async t => {
  const preset = getProvider('azure-openai');
  assert.equal(preset?.defaultModel, '');
  assert.deepEqual(preset?.suggestedModels, []);

  const connection = { provider: 'azure-openai', baseUrl: 'https://example.openai.azure.com/openai' };
  const fetch = t.mock.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), 'https://example.openai.azure.com/openai/v1/chat/completions');
    const body = JSON.parse(init?.body as string);
    assert.equal(body.model, 'evaluation-deployment');
    assert.equal(body.max_completion_tokens, 128);
    assert.equal('max_tokens' in body, false);
    return Response.json(completion);
  });
  const options = { timeoutMs: 1000, signal: new AbortController().signal, fetch };
  await assert.rejects(probeModelConnection(connection, options),
    error => classifyModelTestError(error).code === 'invalid_request');
  assert.equal(fetch.mock.callCount(), 0);

  await probeModelConnection({ ...connection, model: ' evaluation-deployment ' }, options);
  assert.equal(fetch.mock.callCount(), 1);
});

test('Azure 配置从已保存的资源 URL 恢复预设，切换供应商后按当前配置识别', () => {
  const resource = 'https://example.openai.azure.com';
  for (const baseUrl of [`${resource}/openai/v1`, `${resource}/openai/deployments/eval?api-version=2024-10-21`]) {
    assert.equal(resolveCatalogProvider('custom', baseUrl)?.id, 'azure-openai');
    assert.equal(resolveCatalogProvider('openai', baseUrl)?.id, 'openai');
  }
  assert.equal(resolveCatalogProvider('custom', `${resource}.gateway.test/openai/v1`)?.id, 'custom');
});

test('Azure v1 按部署返回的错误调整 token 上限或采样', async () => {
  const url = 'https://example.openai.azure.com/openai/v1/chat/completions';
  const base = { model: 'evaluation-deployment', response_format: { type: 'json_object' } };
  const sampling = { temperature: 0, top_p: 1, seed: 42 };
  const init = { method: 'POST', body: JSON.stringify({ ...base, ...sampling, max_tokens: 512 }) };
  const expected = { ...base, max_completion_tokens: 512 };
  for (const [error, retryBody] of [
    [undefined, undefined],
    [{ param: 'temperature', code: 'unsupported_value' }, expected],
    [{ param: 'top_p', code: null, message: "Unsupported parameter: 'top_p' is not supported with this model." }, expected],
    [{ param: null, code: null, message: 'Unrecognized request argument supplied: max_completion_tokens' },
      { ...base, ...sampling, max_tokens: 512 }],
    [{ param: 'response_format', code: 'unsupported_parameter' }, undefined],
  ] as const) {
    const bodies: unknown[] = [];
    const fetch = getModelFetch(async (_url, request) => {
      bodies.push(JSON.parse(request?.body as string));
      return error && bodies.length === 1 ? Response.json({ error }, { status: 400 }) : Response.json(completion);
    });
    const response = await fetch(url, init);
    assert.deepEqual(bodies, retryBody ? [{ ...expected, ...sampling }, retryBody] : [{ ...expected, ...sampling }]);
    assert.equal(response.status, error && !retryBody ? 400 : 200);
    assert.deepEqual(await response.json(), error && !retryBody ? { error } : completion);
  }
});

test('Azure Responses 按实际拒绝处理采样，保留 Responses token 和结构化输出', async () => {
  const url = 'https://example.openai.azure.com/openai/v1/responses';
  const reply = { id: 'resp-test', output: [] };
  const text = { format: { type: 'json_schema', name: 'evaluation', schema: { type: 'object' } } };
  for (const model of ['evaluation-deployment', 'gpt-5-legacy-alias']) {
    const base = { model, input: 'Reply with OK.', max_output_tokens: 512, text };
    const body = { ...base, temperature: 0, top_p: 1 };
    const error = Response.json({ error: { param: 'temperature', code: 'unsupported_value' } }, { status: 400 });
    const bodies: unknown[] = [];
    const fetch = getModelFetch(async (target, request) => {
      assert.equal(target, url);
      bodies.push(JSON.parse(request?.body as string));
      return bodies.length === 1 ? error : Response.json(reply);
    });
    const response = await fetch(url, { method: 'POST', body: JSON.stringify(body) });
    assert.deepEqual(await response.json(), reply);
    assert.deepEqual(bodies, [body, base]);
  }
});

test('Azure 旧版连接测试保留部署路径和 API 版本，按部署兼容 token 上限', async () => {
  for (const [model, apiVersion, reasoning] of [
    ['gpt-5-legacy-alias', '2024-06-01', false],
    ['evaluation-deployment', '2025-04-01-preview', true],
  ] as const) {
    const deployment = `https://example.openai.azure.com/openai/deployments/${model}`;
    const endpoint = `${deployment}/chat/completions?api-version=${apiVersion}`;
    const tokenLimits: unknown[][] = [];
    await probeModelConnection({
      provider: 'custom', model, baseUrl: reasoning ? endpoint : `${deployment}?api-version=${apiVersion}`,
      headers: { 'api-key': 'test-only' },
    }, {
      timeoutMs: 1000, signal: new AbortController().signal,
      fetch: async (url, init) => {
        assert.equal(String(url), endpoint);
        assert.equal(new Headers(init?.headers).get('api-key'), 'test-only');
        const body = JSON.parse(init?.body as string);
        assert.equal(body.model, model);
        tokenLimits.push([body.max_tokens, body.max_completion_tokens]);
        if (reasoning && 'max_tokens' in body) {
          return Response.json({ error: { param: 'max_tokens', code: 'unsupported_parameter' } }, { status: 400 });
        }
        return Response.json(completion);
      },
    });
    assert.deepEqual(tokenLimits, reasoning ? [[128, undefined], [undefined, 128]] : [[128, undefined]]);
  }
});

test('Azure 旧版评测重试保留代理、请求头和结构化输出', async t => {
  const origin = 'https://example.openai.azure.com';
  const path = '/openai/deployments/eval/chat/completions?api-version=2025-04-01-preview';
  const base = { model: 'eval', response_format: { type: 'json_object' } };
  const body = { ...base, temperature: 0, top_p: 1, seed: 42, max_tokens: 512 };
  const headers = { 'api-key': 'test-only', 'x-custom': 'route-test', 'content-type': 'application/json' };
  const originalEnv = process.env;
  process.env = { ...originalEnv, https_proxy: 'http://proxy.test:3128', no_proxy: 'proxy.test' };
  resetProxyConfigCache();
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(async () => {
    process.env = originalEnv;
    resetProxyConfigCache();
    await agent.close();
  });

  const pool = agent.get(origin);
  const match = { path, method: 'POST', headers };
  pool.intercept(match)
    .reply(400, { error: { param: 'temperature', code: 'unsupported_value' } });
  pool.intercept(match)
    .reply(400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model." } });
  pool.intercept(match).reply(200, completion);
  const dispatch = t.mock.method(ProxyAgent.prototype, 'dispatch', agent.dispatch.bind(agent));
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Azure requests must use the configured proxy'));

  const response = await getModelFetch()(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.deepEqual(await response.json(), completion);
  assert.equal(dispatch.mock.callCount(), 3);
  agent.assertNoPendingInterceptors();
  const bodies = await Promise.all(dispatch.mock.calls.map(async ({ arguments: [request] }) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of request.body as AsyncIterable<Uint8Array>) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString());
  }));
  assert.deepEqual(bodies, [body, { ...base, max_tokens: 512 }, { ...base, max_completion_tokens: 512 }]);
});

test('Azure 旧版 Chat 在上游不识别 max_completion_tokens 时改用 max_tokens', async t => {
  const fetch = t.mock.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(init?.body as string);
    if ('max_completion_tokens' in body) {
      return Response.json({ error: { message: 'Unrecognized request argument supplied: max_completion_tokens' } }, { status: 400 });
    }
    assert.deepEqual(body, { model: 'evaluation-deployment', max_tokens: 128 });
    return Response.json(completion);
  });
  const response = await getModelFetch(fetch)(
    'https://example.openai.azure.com/openai/deployments/eval/chat/completions?api-version=2024-10-21',
    { method: 'POST', body: JSON.stringify({ model: 'evaluation-deployment', max_completion_tokens: 128 }) },
  );
  assert.equal(response.status, 200);
  assert.equal(fetch.mock.callCount(), 2);
});

test('Azure 兼容重试最多两次，保留同一传输参数且仅记录字段名', async t => {
  const url = 'https://example.openai.azure.com/openai/v1/chat/completions';
  const headers = new Headers({ 'api-key': 'test-only', 'x-custom': 'private-header' });
  const signal = new AbortController().signal;
  const base = { model: 'eval', messages: [{ role: 'user', content: 'private-prompt' }] };
  const original = Response.json({ error: { param: 'max_tokens', code: 'unsupported_parameter' } }, { status: 400 });
  const replies = [
    Response.json({ error: { param: 'max_completion_tokens', code: 'unsupported_parameter' } }, { status: 400 }),
    Response.json({ error: { param: 'temperature', code: 'unsupported_value', message: 'private-upstream-message' } }, { status: 400 }),
    original,
  ];
  const bodies: unknown[] = [];
  const warn = t.mock.method(console, 'warn', () => {});
  const fetch = getModelFetch(async (target, init) => {
    assert.equal(target, url);
    assert.equal(init?.headers, headers);
    assert.equal(init?.signal, signal);
    bodies.push(JSON.parse(init?.body as string));
    return replies[bodies.length - 1] ?? assert.fail('Too many compatibility retries');
  });
  const response = await fetch(url, { method: 'POST', headers, signal, body: JSON.stringify({ ...base, max_tokens: 512, temperature: 0 }) });
  assert.equal(response, original);
  assert.equal(response.bodyUsed, false);
  assert.deepEqual(bodies, [
    { ...base, max_completion_tokens: 512, temperature: 0 },
    { ...base, max_tokens: 512, temperature: 0 },
    { ...base, max_tokens: 512 },
  ]);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments.slice(1)), [
    [{ endpoint: 'v1-chat', parameter: 'max_completion_tokens', retry: 1 }],
    [{ endpoint: 'v1-chat', parameter: 'temperature', retry: 2 }],
  ]);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /private-|test-only/);
});

test('Azure 原样返回无法确认兼容性的 400', async t => {
  const cases = [
    ['chat/completions', { param: 'temperature', code: 'invalid_request_error' }],
    ['chat/completions', { param: 'temperature', message: "Unsupported parameter: 'response_format' is not supported with this model." }],
    ['chat/completions', { param: 'max_completion_tokens', code: 'unsupported_value' }],
    ['chat/completions', { param: 'max_completion_tokens', message: "Unsupported value: 'max_completion_tokens' exceeds the model limit." }],
    ['responses', { param: 'max_output_tokens', code: 'unsupported_parameter' }],
    ['chat/completions', 'non-JSON error'],
  ] as const;
  const body = JSON.stringify({ model: 'eval', max_completion_tokens: 512, max_output_tokens: 512, temperature: 0 });
  for (const [path, error] of cases) {
    const payload = typeof error === 'string' ? error : JSON.stringify({ error });
    const original = new Response(payload, { status: 400, headers: { 'x-request-id': 'test-request' } });
    const fetch = t.mock.fn(async () => original);
    const response = await getModelFetch(fetch)(`https://example.openai.azure.com/openai/v1/${path}`, { method: 'POST', body });
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(response, original);
    assert.equal(response.headers.get('x-request-id'), 'test-request');
    assert.equal(await response.text(), payload);
  }
});

test('技能生成的 Anthropic 客户端使用代理和原生 Messages 路径', async t => {
  const originalEnv = process.env;
  process.env = { ...originalEnv, https_proxy: 'http://proxy.test:3128', no_proxy: 'proxy.test' };
  resetProxyConfigCache();
  const mockAgent = new MockAgent();
  mockAgent.disableNetConnect();
  t.after(async () => {
    process.env = originalEnv;
    resetProxyConfigCache();
    await mockAgent.close();
  });

  const modelId = 'claude-sonnet-5-5';
  const reply = {
    id: 'msg-test', type: 'message', role: 'assistant', model: modelId,
    content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  mockAgent.get(/.*/).intercept({ path: /.*/, method: 'POST' })
    .reply(200, reply, { headers: { 'content-type': 'application/json' } }).persist();
  const dispatch = t.mock.method(ProxyAgent.prototype, 'dispatch', mockAgent.dispatch.bind(mockAgent));
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply));

  for (const baseUrl of ['https://api.anthropic.com/v1', ' https://gateway.test/team/v1/messages/ ']) {
    const model = createModel({ provider: 'anthropic', modelId, apiKey: 'test-only', baseUrl });
    assert.equal((await model.invoke('Reply with OK.')).content, 'OK');
  }
  assert.deepEqual(dispatch.mock.calls.map(({ arguments: [request] }) => `${request.origin}${request.path}`), [
    'https://api.anthropic.com/v1/messages',
    'https://gateway.test/team/v1/messages',
  ]);
});

test('共享传输按官方端点转换参数，自定义端点保留原始请求', async () => {
  const sampling = { temperature: 0, top_p: 1, seed: 42 };
  const format = { response_format: {
    type: 'json_schema',
    json_schema: {
      name: 'evaluation',
      strict: true,
      schema: {
        type: 'object', properties: { passed: { type: 'boolean' } }, required: ['passed'], additionalProperties: false,
      },
    },
  } };
  const gatewayFormat = { response_format: { type: 'json_object' } };
  const cases = [
    ['https://api.openai.com/v1/chat/completions',
      { model: 'gpt-6-astra', max_tokens: 1000, ...sampling },
      { model: 'gpt-6-astra', max_completion_tokens: 1000 }],
    ['https://api.openai.com/v1/responses',
      { model: 'gpt-6-luna', ...sampling },
      { model: 'gpt-6-luna' }],
    ...['claude-sonnet-5-5', 'claude-opus-4-7'].map(model => [
      'https://api.anthropic.com/v1/chat/completions',
      { model, ...sampling, ...format },
      { model, seed: 42, ...format },
    ] as const),
    ...[
      'claude-3-5-sonnet-20241022',
      'claude-3-5-sonnet-20240620',
      'claude-3-7-sonnet-20250219',
      'claude-sonnet-4-20250514',
      'claude-opus-4-20250514',
    ].map(model => [
      'https://api.anthropic.com/v1/chat/completions',
      { model, ...sampling, ...format },
      { model, temperature: 0, seed: 42, ...format },
    ] as const),
    ['https://api.anthropic.com/v1/chat/completions',
      { model: 'claude-sonnet-4-20250514', top_p: 0.8 },
      { model: 'claude-sonnet-4-20250514', top_p: 0.8 }],
    ['https://model.test/v1/chat/completions',
      { model: 'gpt-6-astra', ...sampling, ...gatewayFormat },
      { model: 'gpt-6-astra', ...sampling, ...gatewayFormat }],
    ...[
      'https://model.test/openai/v1/responses',
      'https://example.openai.azure.com/openai/responses',
      'https://example.openai.azure.com/team/chat/completions',
      'https://example.openai.azure.com/openai/deployments/eval/responses?api-version=2025-04-01-preview',
    ].map(url => [url, { model: 'gpt-5-alias', max_tokens: 512, ...sampling }, { model: 'gpt-5-alias', max_tokens: 512, ...sampling }] as const),
  ] as const;
  for (const [url, request, expected] of cases) {
    const fetcher = getModelFetch(async (_url, init) => {
      assert.deepEqual(JSON.parse(init?.body as string), expected);
      return Response.json(completion);
    });
    await fetcher(url, { method: 'POST', body: JSON.stringify(request) });
  }
});

test('响应头已经返回但响应体未结束时仍受总截止时间约束', async () => {
  let aborted = false;
  await assert.rejects(probeModelConnection(config, {
    timeoutMs: 30, signal: new AbortController().signal,
    fetch: async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":'));
        init!.signal!.addEventListener('abort', () => {
          aborted = true;
          controller.error(new DOMException('Aborted', 'AbortError'));
        });
      },
    }), { headers: { 'Content-Type': 'application/json' } }),
  }), { name: 'TimeoutError' });
  assert.equal(aborted, true);
});

test('Azure 等待 400 错误体时仍受连接测试的总超时约束', async t => {
  let aborted = false;
  const fetch = t.mock.fn<typeof globalThis.fetch>(async (_url, init) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"error":'));
      init!.signal!.addEventListener('abort', () => {
        aborted = true;
        controller.error(init!.signal!.reason);
      }, { once: true });
    },
  }), { status: 400, headers: { 'content-type': 'application/json' } }));

  await assert.rejects(probeModelConnection({
    provider: 'custom', baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'evaluation-deployment',
  }, { timeoutMs: 50, signal: new AbortController().signal, fetch }), { name: 'TimeoutError' });
  assert.equal(aborted, true);
  assert.equal(fetch.mock.callCount(), 1);
});

test('用户取消会终止底层请求，后续测试可独立成功', async () => {
  const controller = new AbortController();
  let aborted = false;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const probe = probeModelConnection(config, {
    timeoutMs: 1000, signal: controller.signal,
    fetch: async (_url, init) => new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      });
      started();
    }),
  });
  await ready;
  controller.abort();
  await assert.rejects(probe, { name: 'AbortError' });
  assert.equal(aborted, true);
  await probeModelConnection(config, {
    timeoutMs: 1000, signal: new AbortController().signal, fetch: async () => Response.json(completion),
  });
});

test('已取消的请求不会访问模型', async () => {
  await assert.rejects(probeModelConnection(config, {
    timeoutMs: 1000, signal: AbortSignal.abort(),
    fetch: async () => { assert.fail('Must not send a request'); },
  }), { name: 'AbortError' });
});

test('鉴权、限流和服务端错误分类且不重试、不透传服务端敏感消息', async () => {
  for (const [status, code] of [[401, 'authentication'], [403, 'authentication'], [429, 'rate_limit'], [400, 'invalid_request'], [404, 'invalid_request'], [503, 'server']] as const) {
    let calls = 0;
    try {
      await probeModelConnection(config, {
        timeoutMs: 1000, signal: new AbortController().signal,
        fetch: async () => {
          calls++;
          return Response.json({ error: { message: 'secret-token-and-private-url' } }, { status });
        },
      });
      assert.fail('Expected a provider error');
    } catch (error) {
      const classified = classifyModelTestError(error);
      assert.equal(classified.code, code);
      assert.doesNotMatch(classified.error, /secret/);
      assert.equal(calls, 1);
    }
  }
  assert.equal(classifyModelTestError(new OpenAI.APIConnectionError({})).code, 'network');
  assert.equal(classifyModelTestError(new OpenAI.APIConnectionTimeoutError()).code, 'timeout');
  assert.equal(classifyModelTestError(new OpenAI.APIUserAbortError()).code, 'cancelled');
});

test('无有效 choices 不应标记连接成功', async () => {
  await assert.rejects(probeModelConnection(config, {
    timeoutMs: 1000, signal: new AbortController().signal, fetch: async () => Response.json({ choices: [] }),
  }), error => classifyModelTestError(error).code === 'invalid_response');
});

test('非 JSON 响应归类为无效模型响应', async () => {
  await assert.rejects(probeModelConnection(config, {
    timeoutMs: 1000, signal: new AbortController().signal,
    fetch: async () => new Response('invalid JSON', { headers: { 'Content-Type': 'application/json' } }),
  }), error => classifyModelTestError(error).code === 'invalid_response');
});

test('超时和成功结果展示实际耗时、配置预算及操作建议', () => {
  assert.match(formatModelTestResult({ success: false, code: 'timeout', elapsedMs: 60001, timeoutMs: 60000 }, 'zh'), /延长超时/);
  assert.match(formatModelTestResult({ success: true, elapsedMs: 15001, timeoutMs: 90000 }, 'zh'), /15.0 秒（上限 90 秒）/);
});

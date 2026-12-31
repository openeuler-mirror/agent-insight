import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRegisteredModelSession, createRegisteredOpenCodeRuntime } from '../../../../../apps/server/src/bootstrap/registered-model-opencode';
import type { Logger } from '../../../../../packages/core/foundation/common/logging/logger';

const context = { projectId: 'project', workspaceId: 'work', principalId: 'user', requestId: 'registered-session' };
const revision = 'a'.repeat(64);
const logger = { log() {} } as unknown as Logger;

function models(requests: { path?: string; binding?: string; maxOutputTokens?: number }[]) {
  return {
    async readSettings() {
      return {
        configs: [{ id: 'config-1', name: 'test', provider: 'custom', model: 'model-1',
          protocol: 'openai-compatible' as const, testTimeoutMs: 1000, maxTokens: 1024, credentialConfigured: true }],
        activeConfigId: 'config-1', searchProvider: 'none' as const, searchCredentialConfigured: false,
      };
    },
    async bindModel() { return { configId: 'config-1', revision }; },
    async resolveRuntimeModel() { return undefined; },
    async forwardBoundRequest(_scope: unknown, binding: { configId: string; revision: string }, path: string,
      input: unknown, options: { maxOutputTokens?: number }) {
      requests.push({ path, binding: binding.configId + ':' + binding.revision, maxOutputTokens: options.maxOutputTokens });
      assert.deepEqual((input as { payload: { messages: unknown[] } }).payload.messages, [{ role: 'user', content: 'hello' }]);
      return { kind: 'json' as const, body: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }, totalTokens: 0 };
    },
  };
}

test('general OpenCode generation uses a loopback model endpoint and forwards through the registry', async () => {
  const requests: { path?: string; binding?: string; maxOutputTokens?: number }[] = [];
  const session = createRegisteredModelSession(models(requests), logger, 'test-instance');
  const result = await session(context, undefined, async model => {
    assert.equal(model.protocol, 'openai-compatible');
    const response = await fetch(model.baseURL + '/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + model.apiKey },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(response.status, 200);
    return await response.json();
  });
  assert.deepEqual(result, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  assert.deepEqual(requests, [{ path: 'v1/chat/completions', binding: 'config-1:' + revision, maxOutputTokens: 1024 }]);
});


test('the general runtime exposes the active registry model binding', async () => {
  const base = models([]);
  const runtime = createRegisteredOpenCodeRuntime({
    ...base,
    async resolveRuntimeModel() {
      return { revision, model: 'model-1', protocol: 'openai-compatible' as const, baseURL: 'https://models.example.test/v1' };
    },
  }, { capacity: async (_scope, execute) => execute(), logger, instanceId: 'test-instance', binary: '/unused' });
  assert.equal(await runtime.bindRuntimeModel?.(context), 'opencode-registry:' + revision);
});

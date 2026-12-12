import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvaluatorJudge } from '../../../../packages/core/evaluation/application/evaluator-judge';
import { bindModelTextForwarder } from '../../../../packages/core/foundation/model-config/adapters/model-text-forward';
import type { BuiltinJudgeRequest } from '../../../../packages/core/evaluation/interfaces/evaluator-judge';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createModelConnectionProbe } from '../../../../packages/core/foundation/model-config/adapters/model-connection-probe';
import type { ModelConnection, ModelRequestForwarder } from '../../../../packages/core/foundation/model-config/model-configuration-service';

const context = { projectId: 'project', principalId: 'owner', requestId: 'test' };
const rubric = { system: 'Review the answer.', user: 'Shipped' };
const config = { id: 'configured', provider: 'custom', model: 'deepseek-v4-flash',
  protocol: 'openai-compatible', baseUrl: 'https://supplier.test/v1' } as const;

function judgeWith(upstream: typeof fetch, model: ModelConnection & { readonly id: string } = config) {
  const probe = createModelConnectionProbe(upstream);
  const forwarder: ModelRequestForwarder = {
    forwardRequest(scope, id, path, input, complete, options) {
      assert.equal(id, model.id);
      assert.equal(options?.operation, 'experiment-judge');
      assert.equal(options?.taskId, scope.requestId);
      return probe.forward(model, path, input, scope.signal, complete, options);
    },
  };
  const judge = createEvaluatorJudge({ resolveModel: async () => bindModelTextForwarder(forwarder, model) });
  return (request: BuiltinJudgeRequest) => judge(context, request);
}

test('preset judges use the provider output limit while preserving sampling settings', async () => {
  const bodies: Record<string, unknown>[] = [];
  const upstream: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
  };
  const ordinary = judgeWith(upstream);
  for (const request of [
    { ...rubric, sessionTitle: 'exp-judge-preset-agent-task-completion' },
    { ...rubric, sessionTitle: 'exp-judge-content-rigor' },
    { ...rubric, samplingProfile: 'canonical-trajectory' as const },
    { ...rubric, samplingProfile: 'trajectory-quality' as const },
  ]) assert.equal(await ordinary(request), '{}');
  const messages = [{ role: 'system', content: rubric.system }, { role: 'user', content: rubric.user }];
  const priorSampling = { model: config.model, messages, temperature: 0, top_p: 1, seed: 42 };
  assert.deepEqual(bodies, [priorSampling, priorSampling, priorSampling, { ...priorSampling, stream: false }]);

  await judgeWith(upstream, { ...config, model: 'mimo-v2.5-pro' })({ ...rubric, samplingProfile: 'canonical-trajectory' });
  assert.deepEqual(bodies.at(-1), { model: 'mimo-v2.5-pro', messages, temperature: 0, seed: 42, thinking: { type: 'disabled' } });

  await ordinary({ ...rubric, modelOptions: { maxTokens: 6000 } });
  assert.equal(bodies.at(-1)?.max_tokens, 6000);
  await ordinary({ ...rubric, outputLimit: 'platform-default' });
  assert.equal(bodies.at(-1)?.max_tokens, 4096);
  const registered = judgeWith(upstream, { ...config, maxOutputTokens: 15_360 });
  await registered(rubric);
  await registered({ ...rubric, modelOptions: { maxTokens: 20_000 } });
  await registered({ ...rubric, modelOptions: { maxTokens: 6000 } });
  assert.deepEqual(bodies.slice(-3).map(body => body.max_tokens), [15_360, 15_360, 6000]);
  await registered({ ...rubric, outputLimit: 'platform-default' });
  assert.equal(bodies.at(-1)?.max_tokens, 15_360);
  await judgeWith(upstream, { ...config, maxOutputTokens: 512 })(rubric);
  assert.equal(bodies.at(-1)?.max_tokens, 512);
  await judgeWith(async (url, init) => {
    assert.match(String(url), /\/messages$/);
    assert.deepEqual(JSON.parse(String(init?.body)), {
      model: config.model, system: rubric.system, messages: [messages[1]], temperature: 0, max_tokens: 4096,
    });
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] });
  }, { ...config, protocol: 'anthropic' })(rubric);
});

test('preset judge truncation produces a retryable error before JSON parsing', async () => {
  const truncated = (protocol: ModelConnection['protocol']) => judgeWith(async () => Response.json(
    protocol === 'anthropic' ? { stop_reason: 'max_tokens', content: [] }
      : { choices: [{ finish_reason: 'length', message: { content: '{"partial":' } }] },
  ), { ...config, protocol });
  for (const protocol of ['openai-compatible', 'anthropic'] as const) {
    await assert.rejects(truncated(protocol)(rubric), error => error instanceof ApplicationError &&
      error.definition.code === 'EXPERIMENT_JUDGE_OUTPUT_TRUNCATED' && error.definition.retryable === true);
  }
  assert.equal(await truncated('openai-compatible')({ ...rubric, outputLimit: 'platform-default' }), '{"partial":');
  const malformed = judgeWith(async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: 'invalid JSON' } }],
  }));
  assert.equal(await malformed(rubric), 'invalid JSON');
});

test('evidence files use the workspace, and direct-only judging requires a model', async () => {
  const calls: string[] = [];
  const judge = createEvaluatorJudge({
    async resolveModel() { return undefined; },
    async runAgent(_scope, prompt, timeoutMs) {
      assert.equal(prompt, 'Review the answer.\n\nShipped');
      assert.equal(timeoutMs, 120_000);
      calls.push('agent');
      return 'Agent answer';
    },
    async runWorkspace(_scope, input) {
      assert.deepEqual(input, { prompt: 'Review the answer.\n\nShipped', files: { 'reference.txt': 'Shipped' }, timeoutMs: 1000 });
      calls.push('workspace');
      return 'Workspace answer';
    },
  });
  assert.equal(await judge(context, { ...rubric, evidenceFiles: { 'reference.txt': 'Shipped' }, timeoutMs: 1000 }), 'Workspace answer');
  assert.equal(await judge(context, rubric), 'Agent answer');
  await assert.rejects(judge(context, { ...rubric, directOnly: true }), error => error instanceof ApplicationError &&
    error.definition.code === 'EXPERIMENT_JUDGE_MODEL_UNAVAILABLE');
  assert.deepEqual(calls, ['workspace', 'agent']);
});

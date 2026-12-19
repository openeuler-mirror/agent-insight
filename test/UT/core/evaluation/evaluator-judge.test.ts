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
  for (const maxOutputTokens of [4096, 32768]) {
    const legacy = { ...config, testTimeoutMs: 10000, maxOutputTokens };
    const judge = judgeWith(upstream, legacy);
    await judge({ ...rubric, sessionTitle: 'exp-judge-text-conciseness', modelOptions: { temperature: 0 } });
    assert.deepEqual(bodies.at(-1), priorSampling);
    await judge({ ...rubric, modelOptions: { maxTokens: 20_000 } });
    assert.equal(bodies.at(-1)?.max_tokens, 20_000);
    await judge({ ...rubric, outputLimit: 'platform-default' });
    assert.equal(bodies.at(-1)?.max_tokens, 4096);
  }
  await judgeWith(async (url, init) => {
    assert.match(String(url), /\/messages$/);
    assert.deepEqual(JSON.parse(String(init?.body)), {
      model: config.model, system: rubric.system, messages: [messages[1]], temperature: 0, max_tokens: 16_384,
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

test('preset judge records bounded messages and usage without exposing attachments or modifying the verdict', async () => {
  const secret = 'sk-abcdefghijklmnopqrstuvwxyz';
  const answer = JSON.stringify({ verdict: 'pass', detail: secret });
  const judge = createEvaluatorJudge({ resolveModel: async () => async (_scope, request) => {
    assert.ok(request.user.includes('private file'));
    request.onUsage?.({ model: 'sample', durationMs: 42, inputTokens: 9, outputTokens: 3, totalTokens: 12, result: 'completed' });
    return { text: answer };
  } });
  let calls = 0;
  const result = await judge(context, { system: 'Check ' + secret, user: 'Bearer private-token ' + 'a'.repeat(9000),
    sessionTitle: 'exp-judge-statement-extraction', evidenceFiles: { 'sample.txt': 'private file' } }, call => {
    calls++;
    assert.equal(call.stage, 'statement-extraction');
    assert.equal(call.usage?.totalTokens, 12);
    assert.ok(call.user.endsWith('…') && call.user.length === 8001);
    assert.ok(call.output?.includes('pass'));
    assert.doesNotMatch(JSON.stringify(call), /private file|private-token|sk-abcdefghijklmnopqrstuvwxyz/);
  });
  assert.equal(calls, 1);
  assert.equal(result, answer);
  const failed = createEvaluatorJudge({ resolveModel: async () => async () => { throw new Error('upstream private error'); } });
  await assert.rejects(failed(context, rubric, call => {
    calls++;
    assert.equal(call.output, undefined);
    assert.doesNotMatch(JSON.stringify(call), /private error/);
  }), /upstream private error/);
  assert.equal(calls, 2);
});

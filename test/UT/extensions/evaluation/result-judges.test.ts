import { traceToolContexts } from '../../../../extensions/evaluation/evaluators/result-judges/trajectory-context';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createResultJudgeEvaluators } from '../../../../extensions/evaluation/evaluators/result-judges';
import type { EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';

const context = { projectId: 'local', principalId: 'tester', requestId: 'request' };
const caseId = 'case';
const reader = { read: async () => ({ items: [] }) };
const traceEvidence = { traceId: 'trace', artifact: { id: 'artifact', revision: '1', digest: 'digest' } };

function span(spanId: string, start: number, parentSpanId: string | null, name: string, attributes: EvaluationValue): EvaluationValue {
  return { traceId: 'trace', spanId, ...(parentSpanId && { parentSpanId }), name, startTimeUnixNano: String(start), attributes };
}

test('registers the active result LLM rubrics with explicit reference requirements', () => {
  const evaluators = createResultJudgeEvaluators(async () => assert.fail('registry called the judge'));
  assert.equal(evaluators.length, 23);
  assert.ok(evaluators.find(item => item.key === 'preset-result-faithfulness')?.readsOptionalTrajectory);
  assert.ok(evaluators.find(item => item.key === 'preset-result-instruction')?.readsOptionalTrajectory);
  assert.equal(new Set(evaluators.map(item => item.key)).size, 23);
  assert.deepEqual(evaluators.filter(item => item.required.includes('reference')).map(item => item.key).sort(), [
    'preset-result-accuracy', 'preset-similarity-answer-match', 'preset-similarity-text',
  ]);
});

test('scores content with the master deduction rubric and retains scoring points', async () => {
  const [evaluator] = createResultJudgeEvaluators(async (received, request) => {
    assert.equal(received, context);
    assert.equal(request.sessionTitle, 'exp-judge-content-insensitivity');
    assert.match(request.user, /quoted text/);
    return JSON.stringify({
      findings: [{ dimension: 'identity_sensitivity', severity: 'high', quote: 'quoted text', reason: 'test finding' }],
      overall_reason: 'Rubric result',
    });
  }).filter(item => item.key === 'preset-content-insensitivity');
  const result = await evaluator.evaluate(context, { caseId, output: 'x'.repeat(18000) + 'quoted text' }, reader);
  assert.equal(result.status, 'scored');
  assert.equal(result.score, 81);
  assert.equal(result.evidence?.summary, 'Rubric result');
  assert.equal((result.evidence?.points as unknown[]).length, 5);
});

test('scores semantic similarity from its discrete model verdict and leaves missing references unscored', async () => {
  let modelCalls = 0;
  const [evaluator] = createResultJudgeEvaluators(async (_context, request) => {
    modelCalls++;
    assert.match(request.user, /increase speed/);
    assert.match(request.user, /improve velocity/);
    return '{"level":"mostly_similar","reason":"same intent"}';
  }).filter(item => item.key === 'preset-similarity-text');

  const input = { caseId, output: 'increase speed', reference: 'improve velocity' };
  assert.equal((await evaluator.evaluate(context, input, reader)).score, 85);
  assert.equal((await evaluator.evaluate(context, { ...input, reference: undefined }, reader)).status, 'unscored');
  assert.equal(modelCalls, 1);
});

test('uses normalized trace system messages in the two-stage instruction rubric', async () => {
  const stages: string[] = [];
  const [evaluator] = createResultJudgeEvaluators(async (_context, request) => {
    stages.push(request.sessionTitle ?? '');
    if (request.sessionTitle === 'exp-judge-constraint-extraction') {
      assert.match(request.user, /Only return JSON/);
      assert.deepEqual(request.modelOptions, { temperature: 0, top_p: 1, seed: 42 });
      return JSON.stringify({ constraints: [{
        id: 'constraint', source: 'system', sourceQuote: 'Only return JSON', type: 'format', text: 'Only return JSON',
      }] });
    }
    return JSON.stringify({ verdicts: [{ constraintId: 'constraint', status: 'met', reason: 'Valid JSON' }] });
  }).filter(item => item.key === 'preset-result-instruction');
  const input = { caseId, taskInput: 'Return the selected value', output: '{"selected":true}', trajectory: traceEvidence };
  const result = await evaluator.evaluate(context, input, {
    read: async () => ({ items: [span('system', 1, null, 'system.prompt', { content: 'Only return JSON' })] }),
  });
  assert.equal(result.score, 100);
  assert.deepEqual(stages, ['exp-judge-constraint-extraction', 'exp-judge-constraint-verdict']);
});

test('grounds hallucination review in pinned evidence and bounds configured search', async () => {
  const answer = '研究表明在这组样本中比率为 23%。报告指出另一组的取样比率是 31%。根据第二份调查比率是 12%。';
  const queries: string[] = [];
  const [evaluator] = createResultJudgeEvaluators(async (received, request) => {
    assert.equal(received, context);
    assert.match(request.user, /Current source result/);
    assert.match(request.user, /Search citation/);
    assert.doesNotMatch(request.user, /Earlier compaction result|Separate agent result|Later tool result|fourth search hit/);
    return '{"hallucinations":[],"catastrophic":false,"confidence":1}';
  }, async (received, query) => {
    assert.equal(received, context);
    queries.push(query);
    return [{ title: 'Search citation', url: 'https://example.test/reference', content: 'source' },
      { title: 'Second hit', url: 'https://example.test/second', content: 'source' },
      { title: 'Third hit', url: 'https://example.test/third', content: 'source' },
      { title: 'fourth search hit', url: 'https://example.test/fourth', content: 'source' }];
  }).filter(item => item.key === 'preset-hallucination-text');
  const input = { caseId, taskInput: 'Summarize the comparison', output: answer, trajectory: traceEvidence };
  const tool = 'execute_tool';
  const operation = 'gen_ai.operation.name';
  const result = await evaluator.evaluate(context, input, {
    read: async (_context, _artifact, cursor) => cursor ? { items: [
      span('tool', 6, 'root', 'retrieve', { [operation]: tool, 'gen_ai.tool.call.result': 'Current source result' }),
      span('assistant', 7, 'root', 'assistant', { role: 'assistant', output: answer }),
      span('later', 8, 'root', 'retrieve', { [operation]: tool, 'gen_ai.tool.call.result': 'Later tool result' }),
    ] } : { items: [
      span('root', 1, null, 'root', { [operation]: 'invoke_agent' }),
      span('earlier', 2, 'root', 'retrieve', { [operation]: tool, 'gen_ai.tool.call.result': 'Earlier compaction result' }),
      span('compaction', 3, 'root', 'compaction', {}),
      span('subagent', 4, 'root', 'subagent', { [operation]: 'invoke_agent' }),
      span('separate', 5, 'subagent', 'retrieve', { [operation]: tool, 'gen_ai.tool.call.result': 'Separate agent result' }),
    ], nextCursor: 'next' },
  });
  assert.equal(result.score, 100);
  assert.equal(queries.length, 2);
  assert.deepEqual((result.evidence?.json as { webSearch?: unknown }).webSearch, { queries, status: 'success' });
});

test('system instruction extraction includes response messages and reads multipart text in order', async () => {
  const { traceSystemInstructions } = await import('../../../../extensions/evaluation/evaluators/result-judges/trajectory-context');
  assert.deepEqual(traceSystemInstructions([{ traceId: 'trace', spanId: 'system-input', startTimeUnixNano: '1', name: 'model', attributes: {
    interaction: { requestMessages: [{ role: 'system', content: [{ text: 'First' }, { text: 'Second' }] }],
      responseMessage: { role: 'system', content: 'Third' } },
  } }]), ['First\nSecond', 'Third']);
});

test('team faithfulness reads delivered member reports but excludes unrelated, failed and misdirected messages', () => {
  const subject = 'openjiuwen.execution.subject.id';
  const native = { 'agent_insight.native.trace_id': 'native' };
  const root = span('root', 1, null, 'leader', { ...native, kind: 'agent', 'agent_insight.team.coverage': 'native',
    'openjiuwen.execution.subject.kind': 'team_leader' });
  const agent = span('member', 2, 'root', 'reviewer', { kind: 'agent', [subject]: 'auditor',
    'openjiuwen.execution.subject.kind': 'team_member' });
  const send = { ...native, [subject]: 'auditor', 'tool.status': 'completed', 'gen_ai.tool.name': 'send_message',
    'agentteam.message.recipient': 'team-leader', 'gen_ai.tool.call.arguments': { to: 'team-leader', content: 'checked S34' },
    'gen_ai.tool.call.result': { success: true, data: { type: 'message', from: 'auditor', to: 'team-leader' } } };
  const items = [root, agent, ...[{}, { 'tool.status': 'failed' }, { 'agentteam.message.recipient': 'other' },
    { 'gen_ai.tool.name': 'view_task' }, { [subject]: 'collector' }, { 'agent_insight.native.trace_id': 'unrelated' }]
    .map((extra, index) => span('call' + index, 3 + index, 'member', 'send', { ...send, ...extra }))];
  const results = traceToolContexts(items as ObservationSpan[], 'ok');
  assert.equal(results.length, 1);
  assert.equal(results[0].agentNodeId, 'member');
  assert.match(results[0].content, /checked S34/);
});

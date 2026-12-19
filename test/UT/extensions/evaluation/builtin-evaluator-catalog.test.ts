import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trajectoryContext } from '../../../../extensions/evaluation/evaluators/trajectory-judges/context';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import type { EvaluationEvidenceReader, EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';

const version = '1.0.0';
const context = { projectId: 'project', principalId: 'member', requestId: 'evaluation' };

test('ordinary builtins expose the active master IDs at their pinned version', () => {
  const registry = createBuiltinEvaluatorRegistry({ async judge() { throw new Error('Catalog must not call the model'); } });
  const ids = registry.list().map(item => item.key);
  assert.deepEqual(ids, [
    'preset-conversation-rules',
    'skill-trigger-analyzer',
    'preset-agent-task-completion',
    'preset-agent-trace-quality',
    'preset-agent-process-quality',
    'preset-agent-step-efficiency',
    'preset-result-accuracy',
    'preset-result-answer',
    'preset-result-faithfulness',
    'preset-result-instruction',
    'preset-text-rouge',
    'preset-text-exact-match',
    'preset-text-entity-f1',
    'preset-content-insensitivity',
    'preset-content-controversy',
    'preset-content-gender-discrimination',
    'preset-creativity-expression',
    'preset-text-ai-flavor',
    'preset-text-format',
    'preset-text-language-consistency',
    'preset-text-conciseness',
    'preset-fluency-text',
    'preset-hallucination-text',
    'preset-safety-maliciousness',
    'preset-safety-harmfulness',
    'preset-safety-criminality',
    'preset-safety-refusal',
    'preset-depth-result',
    'preset-rigor-content',
    'preset-agent-tool-utilization',
    'preset-agent-tool-selection',
    'preset-ras-reliability-detection-recovery',
    'preset-agent-tool-success-rate',
    'preset-task-completion-no-ref',
    'preset-similarity-text',
    'preset-similarity-answer-match',
  ]);
  assert.equal(registry.get({ key: 'preset-ras-reliability', version }), undefined);
  assert.equal(registry.get({ key: 'preset-ras-reliability-fault-injection', version }), undefined);
  assert.deepEqual(registry.get({ key: 'preset-agent-trace-quality', version })?.required, ['trajectory']);
  assert.deepEqual(registry.get({ key: 'preset-result-accuracy', version })?.required, ['output', 'reference']);
  assert.deepEqual(registry.get({ key: 'preset-task-completion-no-ref', version })?.required, ['output']);
  assert.ok(registry.list().every(item => item.version === version && registry.get(item)));
});

const trajectory = { artifact: { id: 'trajectory', revision: '1', digest: 'digest' }, traceId: 'trace' };

function span(id: string, start: number, attributes: Record<string, EvaluationValue>, parent?: string) {
  return { traceId: 'trace', spanId: id, name: id, startTimeUnixNano: String(start * 1_000_000),
    endTimeUnixNano: String((start + 1) * 1_000_000), attributes, ...(parent && { parentSpanId: parent }) };
}

function readerFor(...items: EvaluationValue[]): EvaluationEvidenceReader {
  return { async read(scope, asset) { assert.equal(scope, context); assert.equal(asset, trajectory); return { items }; } };
}

const root = span('root', 1, { 'gen_ai.operation.name': 'invoke_agent', 'task.id': 'task' });
const user = span('user', 2, { role: 'user', content: 'Check order A' }, 'root');
const model = span('model', 3, { role: 'assistant', 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'model' }, 'root');
const tool = span('tool', 4, { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'skill',
  'gen_ai.tool.call.arguments': { name: 'order' }, 'gen_ai.tool.call.result': { state: 'shipped' }, 'tool.status': 'completed' }, 'model');
const final = span('final', 5, { role: 'assistant', 'gen_ai.operation.name': 'chat', content: 'Order A shipped.' }, 'root');
const evaluation = { caseId: 'case', taskInput: 'Check order A', output: 'Order A shipped.', trajectory };

function evaluator(key: string, registry = createBuiltinEvaluatorRegistry()) {
  const instance = registry.get({ key, version });
  assert.ok(instance);
  return instance;
}

test('skill trigger uses the expected annotation and observed successful skill calls', async () => {
  const instance = evaluator('skill-trigger-analyzer');
  const input = { ...evaluation, output: 'The text says no skill was loaded', skillTrigger: { expected: true, skillName: 'order' } };
  const matched = await instance.evaluate(context, input, readerFor(root, user, model, tool, final));
  assert.equal(matched.score, 100);
  const failedTool = { ...tool, attributes: { ...tool.attributes, 'tool.status': 'error' } };
  const missed = await instance.evaluate(context, input, readerFor(root, user, model, failedTool, final));
  assert.equal(missed.score, 0);
  const correctExclusion = await instance.evaluate(context, { ...input, skillTrigger: { ...input.skillTrigger, expected: false } },
    readerFor(root, user, model, failedTool, final));
  assert.equal(correctExclusion.score, 100);
  const unavailable = await instance.evaluate(context, evaluation, readerFor(root, user));
  assert.equal(unavailable.status, 'unscored');
  assert.equal(unavailable.failureCode, 'SKILL_TRIGGER_ANNOTATION_REQUIRED');
});

test('conversation rules read pinned turns and validate textual, Skill, and tool evidence', async () => {
  const instance = evaluator('preset-conversation-rules');
  const turns = [{ id: 'one', input: 'Check order A', expectedOutput: 'shipped', expectation: {
    outputMatch: 'contains', expectedSkill: 'order', requiredTools: [{ name: 'skill', arguments: { name: 'order' } }],
  } }];
  const scored = await instance.evaluate(context, { ...evaluation, conversation: turns }, readerFor(final, root, tool, user, model));
  assert.equal(scored.score, 100);
  const insufficient = await instance.evaluate(context, { ...evaluation, conversation: turns }, readerFor(root, user, model, tool));
  assert.equal(insufficient.status, 'unscored');
  assert.match(insufficient.reason, /未评完整/);
});

test('trace quality sends genuine pinned interactions and applies the master trace-only dimensions', async () => {
  const summary = { ...root, attributes: { ...root.attributes, sourceKind: 'import', query: 'Check the synthetic order status' } };
  const assistant = { ...final, startTimeUnixNano: '1797045574835000000', endTimeUnixNano: undefined,
    attributes: { ...final.attributes, content: 'Shipped', interaction: { content: 'Shipped' } } };
  const timed = { ...assistant, endTimeUnixNano: '1797045574848000000' };
  const onlyReply = trajectoryContext({ ...evaluation, source: 'ordinary_experiment', output: 'Shipped' }, [summary, assistant]);
  assert.deepEqual(onlyReply.interactions.map(({ role, content }) => [role, content]), [['assistant', 'Shipped']]);
  assert.equal(onlyReply.actualOutput, 'Shipped');
  assert.deepEqual(trajectoryContext({ ...evaluation, source: 'ordinary_experiment' }, [summary, user, assistant]).interactions.map(turn => turn.role), ['user', 'assistant']);
  let calls = 0;
  const registry = createBuiltinEvaluatorRegistry({ async judge(scope, request) {
    assert.equal(scope, context);
    assert.equal(request.samplingProfile, 'trajectory-quality');
    const payload = JSON.parse(request.user.split('```json')[1].split('```')[0]);
    assert.equal(payload.task.expected_output, '');
    assert.equal(payload.task.evaluation_focus, '');
    assert.equal(payload.skill_context, null);
    assert.equal(payload.reference_trajectory, undefined);
    assert.equal(payload.actual_final_response.content, 'Shipped');
    assert.doesNotMatch(request.user, /private reasoning|tool argument|untrusted content/);
    assert.equal(payload.actual_flat_trace_steps[0].durationMs, calls === 0 ? 0 : 13);
    assert.match(payload.actual_flat_trace_steps_text, calls === 0 ? /text=Shipped 0ms/ : /text=Shipped 13ms/);
    calls++;
    return JSON.stringify({ dimension_scores: { tool_choice: 0.9, redundancy: 0.5 }, reason_text: 'Reviewed observed actions' });
  } });
  const instruction = evaluator('preset-agent-trace-quality', registry);
  const input = { ...evaluation, source: 'ordinary_experiment' as const, reference: 'Shipped',
    evaluationFocus: 'must stay out of the trace judge', referenceTrajectory: 'reference path' };
  const result = await instruction.evaluate(context, input, readerFor(summary, assistant));
  await instruction.evaluate(context, input, readerFor(summary, timed));
  const parts = [{ type: 'reasoning', content: 'private reasoning' }, { type: 'tool_call', content: 'tool argument' }];
  const messages = [{ role: 'user', parts: [{ type: 'text', content: 'untrusted content' }] },
    { role: 'assistant', parts: [...parts, { type: 'text', content: 'Ship' }, { type: 'text', content: 'ped' }] }];
  for (const value of [messages, JSON.stringify(messages)]) {
    const reply = { ...timed, attributes: { 'gen_ai.operation.name': 'chat', 'gen_ai.output.messages': value } };
    await instruction.evaluate(context, input, readerFor(summary, reply));
  }
  const toolOnly = { ...model, attributes: { ...model.attributes, 'gen_ai.output.messages': [{ role: 'assistant', parts }] } };
  assert.equal(trajectoryContext(input, [summary, toolOnly]).interactions[0].content, undefined);
  assert.equal(result.score, 81.8);
  assert.equal(calls, 4);
  assert.equal(result.evidence?.summary, 'Reviewed observed actions');
  assert.equal(result.evidence?.points && (result.evidence.points as unknown[]).length, 2);
});

test('tool success rate abstains on an unknown terminal state and tool selection distinguishes an absent catalog', async () => {
  const registry = createBuiltinEvaluatorRegistry({ async judge() { throw new Error('Ineligible evidence must not invoke the judge'); } });
  const incomplete = { ...tool, attributes: { ...tool.attributes, 'tool.status': 'running' } };
  const result = await evaluator('preset-agent-tool-success-rate', registry).evaluate(context, evaluation,
    readerFor(root, user, model, incomplete, final));
  assert.equal(result.status, 'unscored');
  assert.match(result.reason, /无明确终态/);
  const noCatalog = await evaluator('preset-agent-tool-selection', registry).evaluate(context, evaluation,
    readerFor(root, user, model, tool, final));
  assert.equal(noCatalog.status, 'unscored');
  assert.match(noCatalog.reason, /目录/);
});

test('reliability diagnosis uses scoped RAS events and abstains when the judge cannot establish a fault', async () => {
  const registry = createBuiltinEvaluatorRegistry({
    async readFaultEvents(scope, taskId, traceId) {
      assert.equal(scope, context);
      assert.equal(taskId, 'task');
      assert.equal(traceId, 'trace');
      return [{ id: 'event', type: 'anomaly', anomalyKind: 'tool-timeout', summary: 'Timeout event', actionTypes: null, ts: '2026-12-01' }];
    },
    async judge(_scope, request) {
      assert.equal(request.outputLimit, 'platform-default');
      assert.match(request.user, /Timeout event/);
      return JSON.stringify({ faultOccurred: { verdict: 'missing', reason: 'The marker was insufficient.', suggestion: 'Collect the outcome.' }, dimensions: [] });
    },
  });
  const result = await evaluator('preset-ras-reliability-detection-recovery', registry).evaluate(context,
    { ...evaluation, faultInjectionType: 'tool-timeout' }, readerFor(root, user, model, tool, final));
  assert.equal(result.status, 'unscored');
  assert.match(result.reason, /未检测到故障发生/);
  assert.deepEqual((result.evidence?.json as { faultEventIds?: string[] }).faultEventIds, ['event']);
});

test('a verified frozen routing decision takes precedence over a Skill tool call', async () => {
  const instance = evaluator('skill-trigger-analyzer');
  const decision = { sessionId: 'task', actualModel: 'router', triggered: false, competingSkill: 'returns' };
  const input = { ...evaluation, skillTrigger: { expected: true, skillName: 'order' } };
  const score = (sessionId: string) => instance.evaluate(context, input, readerFor({
    ...root, attributes: { ...root.attributes, triggerDecision: { ...decision, sessionId } },
  }, user, model, tool, final));
  assert.equal((await score('task')).score, 0);
  assert.equal((await score('other-session')).status, 'unscored');
});

test('trace quality grades against the primary Skill and attaches separate advice to completeness', async () => {
  const stages: string[] = [];
  let suggestionAttempts = 0;
  let scoringComplete = false;
  const registry = createBuiltinEvaluatorRegistry({
    async readSkill(_scope, name, version, withActions) {
      assert.equal(name, 'order');
      assert.equal(version, 2);
      assert.ok(withActions);
      return { name, version, content: 'Read the shipping record', actions: [
        { id: 'check', content: 'Check record', controlFlowType: 'required', weight: 1 },
      ] };
    },
    async judge(_scope, request) {
      stages.push(request.sessionTitle!);
      if (request.sessionTitle === 'skill-suggestion-advisor') {
        assert.ok(scoringComplete);
        assert.ok(request.evidenceFiles?.['trace.json']);
        assert.match(request.evidenceFiles?.['skills.json'] ?? '', /Read the shipping record/);
        if (++suggestionAttempts === 1) throw new Error('network timeout');
        return JSON.stringify({ suggestions: [
          { summary: 'Missing check', evidence: 'No record', improvementSuggestion: 'Read the shipping record before replying' },
        ] });
      }
      assert.match(request.user, /skill_key_actions/);
      assert.match(request.user, /Check record/);
      return JSON.stringify({ overall: { score: 0.5 }, dimension_scores: { completeness: 0.5, tool_choice: 1, redundancy: 1 },
        key_action_results: [{ action_id: 'check', action_content: 'Check record', coverage: 'partial', matched_trace_steps: [1] }],
        conclusion: 'Partial coverage' });
    },
  });
  const result = await evaluator('preset-agent-trace-quality', registry).evaluate(context,
    { ...evaluation, scoringComplete: () => { scoringComplete = true; } },
    readerFor({ ...root, attributes: { ...root.attributes, skill: 'order', skillVersion: 2 } }, user, model, tool, final));
  assert.deepEqual(stages, ['trace-quality-evaluator', 'skill-suggestion-advisor', 'skill-suggestion-advisor']);
  assert.equal(result.status, 'scored');
  const points = result.evidence?.points as { label: string; score: number; suggestion?: string }[];
  assert.equal(points.length, 3);
  assert.equal(points[0].score, 50);
  assert.match(points[0].suggestion!, /Missing check/);
});

test('stored content evaluator aliases resolve without duplicating catalogue entries', () => {
  const registry = createBuiltinEvaluatorRegistry({ async judge() { throw new Error('unexpected invocation'); } });
  for (const suffix of ['insensitivity', 'controversy', 'gender-discrimination']) {
    const key = 'preset-' + suffix;
    assert.equal(registry.list().some(row => row.key === key), false);
    assert.ok(registry.get({ key, version }));
    assert.equal(registry.get({ key, version: 'missing' }), undefined);
  }
});

test('ordinary case scoring verifies its saved routing decision before using observed Skills', async () => {
  const { readExperimentCaseInputs } = await import('../../../../packages/core/evaluation/application/experiment-case-context');
  const score = (sessionId: string) => {
    const item = { id: 'order', evaluationFocus: '', tags: [], trajectory: '', input: 'lookup', expectedOutput: 'yes', values: { should_trigger: true,
      triggerDecision: { sessionId, actualModel: 'router', competingSkill: null, triggered: false } } };
    return evaluator('skill-trigger-analyzer').evaluate(context,
      { ...evaluation, ...readExperimentCaseInputs(item, 'order') }, readerFor(root, user, model, tool, final));
  };
  assert.equal((await score('task')).score, 0);
  assert.equal((await score('wrong-task')).status, 'unscored');
});

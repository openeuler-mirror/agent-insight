import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trajectoryContext } from '../../../../extensions/evaluation/evaluators/trajectory-judges/context';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import type { TeamTraceProjection } from '../../../../packages/core/observation/interfaces/observation-relationships-service';
import type { EvaluationEvidenceReader, EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';

const version = '1.0.0';
const context = { projectId: 'project', principalId: 'member', requestId: 'evaluation' };

test('ordinary builtins expose the active master IDs at their pinned version', () => {
  const registry = createBuiltinEvaluatorRegistry({ async judge() { throw new Error('Catalog must not call the model'); } });
  const ids = registry.list().map(item => item.key);
  assert.deepEqual(ids, [
    'preset-team-valid-ids',
    'preset-team-checks',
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

test('team rubric ties each check to the owning member and leaves missing evidence unscored', async () => {
  const check = evaluator('preset-team-checks');
  const teamChecks = [
    { member: 'collector', label: 'load', skill: 'collect' },
    { member: 'reviewer', label: 'handoff', tool: 'receipt', field: 'batch', equals: 'M374' },
  ];
  const item = { ...evaluation, referenceTrajectory: JSON.stringify({ teamChecks }) };
  const member = (name: string, leader = false) => span(name, 1, {
    'openjiuwen.execution.subject.id': name, 'openjiuwen.request.id': 'same-request',
    'openjiuwen.execution.subject.kind': leader ? 'team_leader' : 'team_member',
  }, leader ? undefined : 'root');
  const leader = member('root', true);
  const collect = span('collect', 2, { 'skill.name': 'collect', 'tool.status': 'completed' }, 'collector');
  const receipt = (owner: string, batch: boolean) => span('send', 4, {
    'gen_ai.tool.name': 'receipt', output: { count: 3, ...(batch && { batch: 'M374' }) },
  }, owner);
  const rows = [leader, member('collector'), member('reviewer'), collect];
  const run = (...items: EvaluationValue[]) => check.evaluate(context, item, readerFor(...items));
  assert.equal((await run(leader)).status, 'unscored');
  assert.equal((await run(...rows, receipt('collector', true))).status, 'unscored');
  assert.equal((await run(...rows, receipt('reviewer', false))).score, 50);
  assert.equal((await run(...rows, receipt('reviewer', true))).score, 100);
  // Child and parent deliberately reuse both Span IDs.
  const child = { ...member('reviewer'), traceId: 'linked', spanId: 'collector', parentSpanId: undefined };
  const linked = { ...receipt('collector', true), traceId: 'linked', spanId: 'collect' };
  const projected = await check.evaluate(context, item, {
    ...readerFor(leader, member('collector'), collect),
    async readTeam() {
      return { revision: 'team', traceRevision: 'root', incomplete: false,
        members: [{ traceId: 'linked', revision: 'child', spans: [child, linked] }] };
    },
  });
  assert.equal(projected.score, 100);
  assert.match(JSON.stringify(projected.evidence), /"rootTraceId":"trace"/);
  assert.match(JSON.stringify(projected.evidence), /"traceRevision":"child"/);
  const weighted = (when?: object) => ({ ...evaluation, referenceTrajectory: JSON.stringify({
    teamChecks: [{ ...teamChecks[0], weight: 3 }, { ...teamChecks[1], when }],
  }) });
  assert.equal((await check.evaluate(context, weighted(), readerFor(...rows, receipt('reviewer', false)))).score, 75);
  const optional = weighted({ check: 1, passed: false });
  const skipped = await check.evaluate(context, optional, readerFor(...rows));
  assert.equal(skipped.score, 100);
  assert.equal(skipped.evidence?.skipped, 1);
  assert.equal((await check.evaluate(context, optional, readerFor(leader))).status, 'unscored');
  assert.equal((await check.evaluate(context, weighted({ check: 2, passed: true }), readerFor(...rows))).status, 'unscored');
  const wrongOwner = span('send', 4, { ...receipt('collector', true).attributes,
    'openjiuwen.execution.subject.id': 'reviewer', 'openjiuwen.execution.subject.kind': 'team_member' }, 'collector');
  assert.equal((await run(...rows, wrongOwner)).status, 'unscored');
  const failure = span('send', 4, { 'gen_ai.tool.name': 'receipt', output: { success: false, batch: 'M374' } }, 'reviewer');
  assert.equal((await run(...rows, failure)).score, 50);
  const eight = Array.from({ length: 8 }, (_, i) => ({
    member: i < 4 ? 'collector' : 'reviewer', label: 'step ' + i, tool: 'check-' + i,
  }));
  for (const pass of [5, 8]) {
    const actions = eight.map(({ member, tool }, i) => span(tool, i + 4, {
      'gen_ai.tool.name': tool, 'tool.status': i < pass ? 'completed' : 'failed',
    }, member));
    assert.equal((await check.evaluate(context, { ...evaluation, referenceTrajectory: JSON.stringify({ teamChecks: eight }) },
      readerFor(...rows, ...actions))).score, pass === 5 ? 62.5 : 100);
  }
});

test('team checks resolve executions before looking at calls, including reused Span IDs across traces', async () => {
  const subject = 'openjiuwen.execution.subject.id';
  const role = 'openjiuwen.execution.subject.kind';
  const task = 'agentteam.task.id';
  const leader = span('leader', 1, { 'gen_ai.operation.name': 'invoke_agent', [subject]: 'lead', [role]: 'team_leader',
    'openjiuwen.request.id': 'req', 'gen_ai.conversation.id': 'session' });
  const member = (id: string, taskId: string, who = 'worker') => span(id, 2, {
    'gen_ai.operation.name': 'invoke_agent', [subject]: who, [role]: 'team_member', 'gen_ai.conversation.id': 'session',
    'openjiuwen.execution.subject.display_name': 'collector', 'openjiuwen.execution.subject.parent_id': 'lead', [task]: taskId,
  }, 'leader');
  const first = member('first', 'one'), second = member('second', 'two');
  const receipt = (parent: string, success: boolean, time: number) => span('call-' + time, time, {
    'gen_ai.tool.name': 'receipt', [subject]: 'worker', output: { success },
  }, parent);
  const dispatch = (id: string, owner = 'lead') => span('dispatch-' + id, 1, {
    [subject]: owner, 'tool.status': 'completed', 'agentteam.task.action': 'dispatch', 'agentteam.task.assignee': 'worker', [task]: id,
  }, 'leader');
  const check = { member: 'collector', tool: 'receipt', label: 'handoff' };
  const run = async (rows: EvaluationValue[], taskId?: string, members: TeamTraceProjection['members'] = [], incomplete = false) => {
    const result = await evaluator('preset-team-checks').evaluate(context,
      { ...evaluation, referenceTrajectory: JSON.stringify({ teamChecks: [{ ...check, taskId }] }) },
      { ...readerFor(leader, ...rows), async readTeam() { return { revision: 'team', traceRevision: 'root', incomplete, members }; } });
    assert.ok(Array.isArray(result.evidence?.points));
    const [point] = result.evidence.points;
    if (result.score === undefined) {
      assert.equal(result.status, 'unscored');
      assert.equal(point.score, null);
      assert.equal(point.status, 'unknown');
    }
    return { score: result.score, ...point.evidence.json };
  };
  const failed = receipt('first', false, 3), passed = receipt('second', true, 4);
  const both = [first, failed, second, passed];
  assert.equal((await run([first, failed])).score, 0);
  assert.equal((await run([first, failed, receipt('first', true, 4)])).score, 100);
  for (const rows of [both, [...both].reverse(), [first, receipt('first', true, 3), second, receipt('second', false, 4)],
    [first, second, passed], [...both, dispatch('one', 'stranger')], [...both, dispatch('one'), dispatch('two')]]) {
    const proof = await run(rows);
    assert.equal(proof.score, undefined);
    assert.equal(proof.resolution, 'ambiguous_execution');
    assert.equal(proof.matchedExecutions, 2);
    assert.equal(proof.spanId, undefined);
    assert.equal(proof.executionSpanId, undefined);
  }
  assert.equal((await run(both, 'one')).score, 0);
  assert.equal((await run(both, 'two')).score, 100);
  assert.equal((await run([first, failed], 'absent')).score, undefined);
  assert.equal((await run([first, failed, member('second', 'one'), passed], 'one')).score, undefined);
  assert.equal((await run([first, failed, member('second', 'two', 'other'), passed])).score, undefined);
  assert.equal((await run([first, failed, { ...leader, spanId: 'other' }])).score, undefined);
  const other = member('other', 'other', 'other');
  const unrelated = { ...other, attributes: { ...other.attributes, 'openjiuwen.execution.subject.display_name': 'auditor' } };
  assert.equal((await run([first, failed, unrelated, { ...unrelated, spanId: 'again' }])).score, 0);
  const chat = span('model', 2, { ...first.attributes, 'gen_ai.operation.name': 'chat' }, first.spanId);
  assert.equal((await run([first, chat, { ...failed, parentSpanId: chat.spanId }])).score, 0);
  const foreign = { ...first, attributes: { ...first.attributes, 'openjiuwen.execution.subject.parent_id': 'wrong' } };
  assert.equal((await run([foreign, failed])).score, undefined);
  const wrongTask = { ...passed, attributes: { ...passed.attributes, [task]: 'one' } };
  assert.equal((await run([second, wrongTask], 'two')).score, undefined);
  const send = dispatch('one');
  assert.equal((await run([...both, { ...send, attributes: { ...send.attributes, 'tool.status': 'failed' } }])).score, undefined);
  const skill = span('skill', 3, { 'skill.name': 'collect', 'tool.status': 'completed' }, second.spanId);
  const conditional = await evaluator('preset-team-checks').evaluate(context, { ...evaluation,
    referenceTrajectory: JSON.stringify({ teamChecks: [
      { member: 'collector', skill: 'collect', label: 'load', weight: 2 },
      { ...check, taskId: 'two', when: { check: 1, passed: true } },
    ] }) }, readerFor(leader, ...both, skill));
  assert.equal(conditional.status, 'unscored');
  assert.equal(conditional.evidence?.pending, 2);
  assert.equal(conditional.evidence?.applicableWeight, 2);
  const delegated = await run([...both, dispatch('one')]);
  assert.equal(delegated.score, 0);
  assert.equal(delegated.executionSpanId, 'first');
  assert.equal(delegated.taskId, 'one');
  assert.equal(delegated.spanId, failed.spanId);
  assert.equal(delegated.matchedCalls, 1);
  const child = { traceId: 'child', revision: 'child-r', spans: [
    { ...second, traceId: 'child', spanId: first.spanId, parentSpanId: undefined,
      attributes: { ...second.attributes, 'openjiuwen.request.id': 'req' } },
    { ...passed, traceId: 'child', parentSpanId: first.spanId, spanId: failed.spanId },
  ] };
  const local = [first, failed];
  assert.equal((await run(local, undefined, [child])).score, undefined);
  assert.equal((await run(local, 'one', [child])).score, 0);
  const selected = await run(local, 'two', [child]);
  assert.equal(selected.score, 100);
  assert.equal(selected.traceId, 'child');
  assert.equal(selected.executionSpanId, first.spanId);
  assert.equal(selected.traceRevision, 'child-r');
  const unlinked = { ...child, spans: [{ ...child.spans[0], attributes: second.attributes }, child.spans[1]] };
  assert.equal((await run(local, 'two', [unlinked])).score, undefined);
  const proof = dispatch('two');
  assert.equal((await run([...local, proof], 'two', [unlinked])).score, 100);
  // Revalidate old snapshots even if an earlier projection already included the child.
  const conflicts: Record<string, string>[] = [
    { 'gen_ai.conversation.id': 'session', 'agentteam.session.id': 'other' }, { 'task.id': 'other' },
    { 'agentteam.session.id': 'other' }, { 'gen_ai.conversation.id': 'other' },
  ];
  for (const fields of conflicts) {
    const invalid = { ...proof, attributes: { ...proof.attributes, ...fields } };
    assert.equal((await run([...local, invalid], 'two', [unlinked])).score, undefined);
    const ancestor = span('parent', 1, fields, leader.spanId);
    assert.equal((await run([...local, ancestor, { ...proof, parentSpanId: ancestor.spanId }], 'two', [unlinked])).score, undefined);
    // The same dispatch must not select the successful execution locally or via a matching request.
    assert.equal((await run([...both, invalid])).score, undefined);
    assert.equal((await run([...local, invalid], undefined, [child])).score, undefined);
    assert.equal((await run([...both, ancestor, { ...proof, parentSpanId: ancestor.spanId }])).score, undefined);
    const foreignMember = { ...second, attributes: { ...second.attributes, 'gen_ai.conversation.id': '', ...fields } };
    assert.equal((await run([foreignMember, passed], 'two')).score, undefined);
    assert.equal((await run([second, { ...passed, attributes: { ...passed.attributes, ...fields } }])).score, undefined);
    assert.equal((await run([second, { ...ancestor, parentSpanId: second.spanId },
      { ...passed, parentSpanId: ancestor.spanId }])).score, undefined);
  }
  assert.equal((await run([...both, proof, { ...proof, spanId: 'duplicate' }])).score, undefined);
  assert.equal((await run([...both, { ...proof, attributes: { ...proof.attributes,
    'agentteam.session.id': 'session', 'task.id': 'legacy' } }])).score, 100);
  assert.equal((await run([second, { ...passed, attributes: { ...passed.attributes, 'task.id': 'session' } }])).score, 100);
  const failures: Record<string, string>[] = [{ 'tool.status': 'failed' }, { 'otel.status_code': 'ERROR' },
    { 'gen_ai.tool.call.result': '{"success":false}' }, { 'tool.status': 'running' }];
  for (const failed of failures) {
    const invalid = { ...proof, attributes: { ...proof.attributes, ...failed } };
    assert.equal((await run([...local, invalid], 'two', [unlinked])).score, undefined);
  }
  assert.equal((await run([second, passed], undefined, [], true)).score, undefined);
});

test('team handoffs grade contributors independently of the delivered union', async () => {
  const check = evaluator('preset-team-checks');
  const rubric = [
    { member: 'a', tool: 'send_message', label: 'first', validIds: { expected: ['1'] } },
    { member: 'b', tool: 'send_message', label: 'second', validIds: { expected: ['2'] } },
    { member: 'leader', tool: 'delivery', label: 'remove', validIds: { mergeFrom: [1, 2], exclude: ['1'] } },
  ];
  const agent = (id: string) => span(id, 1, { 'gen_ai.operation.name': 'invoke_agent',
    'openjiuwen.execution.subject.id': id, 'openjiuwen.execution.subject.kind': id === 'leader' ? 'team_leader' : 'team_member' },
    id === 'leader' ? undefined : 'leader');
  const message = (id: string, validIds: string[]) => span('msg-' + id, 2, {
    'gen_ai.tool.name': 'send_message', 'openjiuwen.execution.subject.id': id,
    'gen_ai.tool.call.arguments': JSON.stringify({ to: 'team-leader', content: JSON.stringify({ validIds }) }),
    'gen_ai.tool.call.result': '{"success":true}' }, id);
  const score = (returned: string[], delivered: string[], duplicate = false) => check.evaluate(context,
    { ...evaluation, output: JSON.stringify({ validIds: delivered }), referenceTrajectory: JSON.stringify({ teamChecks: rubric }) },
    readerFor(agent('leader'), agent('a'), agent('b'), message('a', ['1']), message('b', returned),
      ...(duplicate ? [{ ...message('b', returned), spanId: 'resent' }] : [])));
  for (const [returned, delivered, points, total] of [
    [['2', '3'], ['1', '2', '3'], [100, 0, 0], 33.3],
    [['2', '3'], ['2', '3'], [100, 0, 100], 66.7],
    [['2'], ['1', '2'], [100, 100, 0], 66.7],
    [['2'], ['2'], [100, 100, 100], 100],
  ] as const) {
    const result = await score([...returned], [...delivered]);
    assert.equal(result.score, total);
    assert.ok(Array.isArray(result.evidence?.points));
    assert.deepEqual(result.evidence.points.map(p => p.score), points);
  }
  assert.equal((await score(['2'], ['2'], true)).status, 'unscored');
  const receipt = message('b', ['2']);
  const scopedLeader = { ...agent('leader'), attributes: { ...agent('leader').attributes,
    'agentteam.session.id': 'session', 'openjiuwen.request.id': 'req' } };
  for (const remote of [false, true]) {
    for (const [fields, valid] of [
      [{ 'gen_ai.conversation.id': 'session', 'agentteam.session.id': 'other' }, false],
      [{ 'task.id': 'other' }, false], [{ 'agentteam.session.id': 'other' }, false],
      [{ 'gen_ai.conversation.id': 'session', 'task.id': 'legacy' }, true],
    ] as const) {
      const b = { ...agent('b'), attributes: { ...agent('b').attributes, 'openjiuwen.request.id': 'req',
        'gen_ai.conversation.id': 'session' } };
      const call = { ...receipt, attributes: { ...receipt.attributes, ...fields } };
      const result = await check.evaluate(context, { ...evaluation, output: '{"validIds":["2"]}',
        referenceTrajectory: JSON.stringify({ teamChecks: rubric }) }, {
        ...readerFor(scopedLeader, agent('a'), message('a', ['1']), ...(remote ? [] : [b, call])),
        async readTeam() { return { revision: 'team', traceRevision: 'root', incomplete: false,
          members: remote ? [{ traceId: 'child', revision: 'child-r', spans: [
            { ...b, traceId: 'child', parentSpanId: undefined }, { ...call, traceId: 'child' },
          ] }] : [] }; },
      });
      assert.ok(Array.isArray(result.evidence?.points));
      assert.deepEqual(result.evidence.points.map(p => p.score), valid ? [100, 100, 100] : [100, null, null]);
    }
  }
  const withExtra = (attrs: Record<string, string>) => check.evaluate(context, {
    ...evaluation, output: '{"validIds":["2"]}', referenceTrajectory: JSON.stringify({ teamChecks: rubric }),
  }, readerFor(agent('leader'), agent('a'), agent('b'), message('a', ['1']), receipt,
    { ...receipt, spanId: 'other', attributes: { ...receipt.attributes, ...attrs } }));
  assert.equal((await withExtra({ 'gen_ai.tool.call.arguments': '{"to":"a","content":"notice"}' })).score, 100);
  assert.equal((await withExtra({ 'gen_ai.tool.call.result': '{"success":false}' })).score, 100);
  assert.equal((await withExtra({ 'tool.status': 'failed' })).status, 'unscored');
  // Match recipients across versions, without treating a missing "to" as a peer notice.
  const addresses = (args: Record<string, string>, to = 'team-leader', from = 'b', recipient = 'team-leader') => ({
    'agentteam.message.recipient': recipient,
    'gen_ai.tool.call.arguments': JSON.stringify({ ...args, content: '{"validIds":["2"]}' }),
    'gen_ai.tool.call.result': JSON.stringify({ success: true, data: { type: 'message', from, to } }),
  });
  const single = (fields: Record<string, string>) => check.evaluate(context, {
    ...evaluation, output: '{"validIds":["2"]}', referenceTrajectory: JSON.stringify({ teamChecks: rubric }),
  }, readerFor(agent('leader'), agent('a'), agent('b'), message('a', ['1']),
    { ...receipt, attributes: { ...receipt.attributes, ...fields } }));
  for (const field of ['to', 'recipient', 'target']) {
    const argsOnly = { 'gen_ai.tool.call.arguments': JSON.stringify({ [field]: 'leader', content: '{"validIds":["2"]}' }) };
    assert.equal((await single(argsOnly)).score, 100, field);
    assert.equal((await withExtra(argsOnly)).status, 'unscored', field);
    const fields = addresses({ [field]: 'leader' });
    assert.equal((await single(fields)).score, 100, field);
    const duplicate = await withExtra({ ...fields,
      'gen_ai.tool.call.arguments': JSON.stringify({ [field]: 'team-leader', content: '{"validIds":["777"]}' }) });
    assert.ok(Array.isArray(duplicate.evidence?.points));
    assert.deepEqual(duplicate.evidence.points.map(p => p.score), [100, null, null], field);
  }
  assert.equal((await single(addresses({}))).score, 100);
  assert.equal((await withExtra(addresses({ target: 'a' }, 'a', 'b', 'a'))).score, 100);
  assert.equal((await withExtra(addresses({ recipient: 'peer' }, 'peer', 'b', 'peer'))).score, 100);
  const id = 'team-member:s:teamA:auditor';
  const display = 'openjiuwen.execution.subject.display_name';
  const named = (subject: string, names: Record<string, string>) => {
    const row = agent(subject);
    return { ...row, attributes: { ...row.attributes, ...names } };
  };
  for (const [showName, from, duplicateName, accepted] of [
    [false, 'auditor', false, true], [true, 'auditor', false, true], [true, id, false, true],
    [true, 'Quality Reviewer', false, true], [true, 'runtime-alias', false, true],
    [true, 'other-member', false, false], [true, 'auditor', true, false], [true, id, true, true],
  ] as const) {
    const worker = named(id, { 'gen_ai.agent.name': 'auditor', 'agent.name': 'runtime-alias',
      ...(showName && { [display]: 'Quality Reviewer' }) });
    const handoff = message(id, ['2']);
    const result = await check.evaluate(context, { ...evaluation, output: '{"validIds":["2"]}',
      referenceTrajectory: JSON.stringify({ teamChecks: [{ ...rubric[1], member: id },
        { ...rubric[2], validIds: { mergeFrom: [1], exclude: [] } }] }),
    }, readerFor(named('leader', { [display]: 'Coordinator', 'gen_ai.agent.name': 'chief' }), worker,
      ...(duplicateName ? [named('other-member', { [display]: 'Auditor Two', 'gen_ai.agent.name': 'auditor' })] : []),
      { ...handoff, attributes: { ...handoff.attributes,
        ...addresses({ to: from === 'runtime-alias' ? 'chief' : 'team-leader' }, 'team-leader', from) } }));
    assert.ok(Array.isArray(result.evidence?.points));
    assert.deepEqual(result.evidence.points.map(p => p.score), accepted ? [100, 100] : [null, null], from);
    assert.equal(result.evidence.points[0].evidence.json.handoffIssue, accepted ? undefined : 'conflicting_receipt');
  }
  for (const fields of [
    addresses({ to: 'leader' }, 'a'), addresses({ to: 'leader' }, 'leader', 'a'),
    addresses({ to: 'leader' }, 'leader', 'b', 'a'), addresses({ to: 'leader', recipient: 'a' }),
    { ...addresses({ to: 'leader' }), 'agentteam.message.sender': 'a' },
    { 'gen_ai.tool.call.arguments': '{"content":"notice"}' },
  ]) {
    for (const result of [await single(fields), await withExtra(fields)]) {
      assert.ok(Array.isArray(result.evidence?.points));
      assert.deepEqual(result.evidence.points.map(p => p.score), [100, null, null]);
    }
  }
  for (const length of [100, 102, 120]) {
    const ids = Array.from({ length }, (_, n) => String(n));
    const large = [ids.slice(0, length / 2), ids.slice(length / 2)];
    const largeChecks = large.map((expected, i) => ({ ...rubric[i], validIds: { expected } }));
    const union = (validIds: string[]) => check.evaluate(context, {
      ...evaluation, output: JSON.stringify({ validIds }), referenceTrajectory: JSON.stringify({
        teamChecks: [...largeChecks, { ...rubric[2], validIds: { mergeFrom: [1, 2], exclude: [] } }],
      }),
    }, readerFor(agent('leader'), agent('a'), agent('b'), message('a', large[0]), message('b', large[1])));
    assert.equal((await union(ids)).score, 100);
    assert.equal((await union([...ids.slice(1), ids[1]])).score, 66.7);
  }
  const repeated = await check.evaluate(context,
    { ...evaluation, output: '{"validIds":["2"]}', referenceTrajectory: JSON.stringify({ teamChecks: rubric }) },
    readerFor(agent('leader'), agent('a'), agent('b'), { ...agent('b'), spanId: 'second-b' },
      message('a', ['1']), message('b', ['2'])));
  assert.equal(repeated.status, 'unscored');
  assert.ok(Array.isArray(repeated.evidence?.points));
  assert.deepEqual(repeated.evidence.points.map(p => p.score), [100, null, null]);
});

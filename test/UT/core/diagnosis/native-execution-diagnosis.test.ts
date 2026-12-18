import { executionProjection } from '../../../../packages/core/observation/application/indexed-observation';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { findDebugEvidence, makeTraceDiagnosisReport, parseModelFindings, parseSkillReview } from '../../../../packages/core/diagnosis/application/trace-diagnosis-evidence';
import { createNativeTraceDiagnosis } from '../../../../packages/core/diagnosis/application/native-execution-diagnosis';
import { diagnosisRunCapabilities } from '../../../../packages/core/diagnosis/application/diagnosis-optimization-evidence';
import type { DiagnosisRun } from '../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import type { TraceDiagnosisRecords, StoredNativeDebugJob } from '../../../../packages/core/diagnosis/interfaces/internal/trace-diagnosis-records';
import type { ObservationSpan, ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';

const traceId = 'a9'.repeat(16);
const root = 'a1'.repeat(8);
const tool = 'a2'.repeat(8);
const child = 'a3'.repeat(8);
const span = (spanId: string, name: string, start: string, parentSpanId?: string, attributes = {}): ObservationSpan => ({
  traceId, spanId, name, startTimeUnixNano: start, endTimeUnixNano: String(Number(start) + 5), parentSpanId, attributes,
});
const trace = {
  traceId, rootSpanId: root, revision: 'r1', indexing: false,
  spans: [span(tool, 'lookup', '20', root, { kind: 'tool', 'otel.status_code': 'ERROR', output: 'database timeout' }),
    span(root, 'checkout', '10', undefined, { kind: 'agent', query: 'Check order' }),
    span(child, 'sub-agent', '30', root, { kind: 'agent', 'skill.name': 'status', 'skill.version': 3 })],
} as ObservationTraceDetail;

test('produces findings and timeline anchors from actual indexed execution evidence', () => {
  const evidence = findDebugEvidence(trace, traceId, [], executionProjection);
  const report = makeTraceDiagnosisReport(evidence, new Date(0).toISOString(), 17);
  assert.deepEqual(report.stepRecords?.map(record => record.spanId), [root, tool, child]);
  assert.equal(report.stepRecords?.[1].environmentResponse, 'database timeout');
  assert.equal(report.issues[0].spanId, tool);
  assert.equal(report.issues[0].errorType, 'TOOL_EXECUTION_ERROR');
  assert.equal(report.stats.llmCallCount, 0);
  assert.equal(report.stats.stepCount, 3);
  assert.equal(report.findings[0]?.supplementalEvidence?.[0].anchors[0].spanId, tool);
  const childEvidence = findDebugEvidence(trace, traceId + ':' + child, [], executionProjection);
  assert.deepEqual(childEvidence.steps.map(step => step.spanId), [child]);
  assert.deepEqual(childEvidence.skill, { name: 'status', version: 3 });
  assert.throws(() => findDebugEvidence(trace, traceId + ':' + tool, [], executionProjection), /Execution not found/);
});

test('Skills review accepts a Jiuwen version snapshot only for the execution that owns it', () => {
  const digest = 'sha256:' + 'c'.repeat(64);
  const fields = { kind: 'skill', 'service.name': 'jiuwenswarm-agent', 'gen_ai.tool.name': 'skill_tool', 'skill.name': 'xlsx', 'skill.version': 2,
    'skill.digest': digest };
  const expected = { name: 'xlsx', version: 2, digest };
  const agent = span(root, 'main', '10', undefined, { kind: 'agent' });
  const subagent = span(child, 'member', '20', root, { kind: 'agent' });
  const load = span(tool, 'skill_tool', '30', root, { ...fields, 'gen_ai.tool.call.arguments': '{"skill_name":"xlsx"}',
    'gen_ai.tool.call.result': '{"success":true}' });
  const single = { ...trace, spans: [agent, load] };
  const pending = { ...trace, spans: [agent, { ...load, parentSpanId: child }] };
  const pendingEvidence = findDebugEvidence(pending, traceId, [], executionProjection);
  assert.equal(pendingEvidence.skill, undefined);
  assert.equal(pendingEvidence.steps[1].outsideExecution, true);
  assert.deepEqual(executionProjection.summarize(pending)[0].skills, []);
  const legacy = { ...trace, spans: [agent, { ...load, parentSpanId: undefined }] };
  const legacyEvidence = findDebugEvidence(legacy, traceId, [], executionProjection);
  assert.deepEqual(legacyEvidence.skill, expected);
  assert.equal(legacyEvidence.steps[1].outsideExecution, undefined);
  const failedLegacy = { ...legacy, spans: [agent, { ...legacy.spans[1], attributes: { ...fields, 'otel.status_code': 'ERROR' } }] };
  assert.equal(findDebugEvidence(failedLegacy, traceId, [], executionProjection).skill, undefined);
  const subject = 'openjiuwen.execution.subject.id';
  for (const owner of ['main', 'other']) {
    const declared = { ...pending, spans: [
      { ...agent, attributes: { ...agent.attributes, [subject]: 'main' } },
      { ...pending.spans[1], attributes: { ...fields, [subject]: owner } },
    ] };
    assert.deepEqual(findDebugEvidence(declared, traceId, [], executionProjection).skill, owner === 'main' ? expected : undefined);
    assert.deepEqual(executionProjection.summarize(declared)[0].skills, owner === 'main' ? ['xlsx'] : []);
  }
  const main = { ...agent, attributes: { ...agent.attributes, [subject]: 'main' } };
  const memberLoad = { ...load, attributes: { ...load.attributes, [subject]: 'B' } };
  const incomplete = { ...trace, spans: [main, subagent, memberLoad] };
  const before = findDebugEvidence(incomplete, traceId, [], executionProjection);
  assert.equal(before.skill, undefined);
  assert.equal(before.steps.find(step => step.spanId === tool)?.outsideExecution, true);
  assert.deepEqual(executionProjection.summarize(incomplete).map(row => row.skills), [[], []]);
  const member = span('a7'.repeat(8), 'B', '25', root, { kind: 'agent', [subject]: 'B' });
  const complete = { ...trace, spans: [main, subagent, member, { ...memberLoad, parentSpanId: member.spanId }] };
  assert.equal(findDebugEvidence(complete, traceId, [], executionProjection).skill, undefined);
  assert.deepEqual(findDebugEvidence(complete, traceId + ':' + member.spanId, [], executionProjection).skill, expected);
  assert.deepEqual(executionProjection.summarize(complete).map(row => row.skills), [[], [], ['xlsx']]);
  const lone = { ...pending, rootSpanId: tool, spans: pending.spans.slice(1) };
  assert.equal(findDebugEvidence(lone, traceId, [], executionProjection).skill, undefined);
  assert.deepEqual(executionProjection.summarize(lone)[0].skills, []);
  const connected = { ...pending, spans: [...pending.spans, span(child, 'step', '20', root, { kind: 'chain' })] };
  assert.deepEqual(findDebugEvidence(connected, traceId, [], executionProjection).skill, expected);
  assert.deepEqual(executionProjection.summarize(connected)[0].skills, ['xlsx']);
  const evidence = findDebugEvidence(single, traceId, [], executionProjection);
  assert.deepEqual(evidence.skill, expected);
  assert.equal(evidence.steps[1].inputContext, '{"skill_name":"xlsx"}');
  const findings = parseModelFindings(JSON.stringify({ findings: [
    { spanId: tool, severity: 'low', summary: 'Loaded workbook instructions.', guidance: 'Check the selected sheet.' },
  ] }), evidence);
  assert.equal(findings[0].evidence, '{"success":true}');
  const team = { ...trace, spans: [agent, subagent, { ...load, parentSpanId: child }] };
  assert.equal(findDebugEvidence(team, traceId, [], executionProjection).skill, undefined);
  assert.deepEqual(findDebugEvidence(team, traceId + ':' + child, [], executionProjection).skill, expected);
  const nested = span('a4'.repeat(8), 'member', '25', child, { kind: 'agent' });
  const deep = { ...trace, spans: [agent, subagent, nested, { ...load, parentSpanId: nested.spanId }] };
  assert.equal(findDebugEvidence(deep, traceId + ':' + child, [], executionProjection).skill, undefined);
  assert.deepEqual(findDebugEvidence(deep, traceId + ':' + nested.spanId, [], executionProjection).skill, expected);
  const second = span('a5'.repeat(8), 'skill_tool', '40', root, { ...fields, 'skill.version': 3 });
  assert.equal(findDebugEvidence({ ...trace, spans: [agent, load, second] }, traceId, [], executionProjection).skill, undefined);
  const other = { ...load, attributes: { ...load.attributes, 'service.name': 'other', 'gen_ai.operation.name': 'execute_skill', executionId: 'independent' } };
  assert.equal(findDebugEvidence({ ...trace, spans: [agent, other] }, traceId, [], executionProjection).skill, undefined);
  const changedDigest = { ...second, attributes: { ...fields, 'skill.digest': 'sha256:' + 'd'.repeat(64) } };
  assert.equal(findDebugEvidence({ ...trace, spans: [agent, load, changedDigest] }, traceId, [], executionProjection).skill, undefined);
  const failed = span('a6'.repeat(8), 'skill_tool', '21', child, { kind: 'skill', 'service.name': 'jiuwenswarm-agent', 'gen_ai.tool.name': 'skill_tool',
    'skill.name': 'xlsx', 'otel.status_code': 'ERROR', 'gen_ai.tool.call.result': '{"success":false}' });
  const retry = { ...team, spans: [...team.spans, failed] };
  const retried = findDebugEvidence(retry, traceId + ':' + child, [], executionProjection);
  assert.equal(retried.steps[1].errorType, 'TOOL_EXECUTION_ERROR');
  assert.deepEqual(retried.skill, expected);
  const conflict = { ...retry, spans: [...retry.spans, { ...second, parentSpanId: child }] };
  assert.equal(findDebugEvidence(conflict, traceId + ':' + child, [], executionProjection).skill, undefined);
  const failedOnly = { ...trace, spans: [agent, subagent, { ...failed, attributes: { ...fields, 'gen_ai.tool.call.result': '{"success":false}' } }] };
  assert.equal(findDebugEvidence(failedOnly, traceId + ':' + child, [], executionProjection).skill, undefined);
});

test('Skill review and import keep the timeline but use only the matching Skill of the owning Agent', async t => {
  const digest = 'sha256:' + 'c'.repeat(64);
  const loader = (id: string, parent: string, name: string) => span(id.repeat(8), 'skill_tool', '30', parent, {
    kind: 'skill', 'service.name': 'jiuwenswarm-agent', 'gen_ai.tool.name': 'skill_tool', 'skill.name': name, 'skill.version': 2, 'skill.digest': digest,
  });
  const team = { ...trace, spans: [
    span(root, 'main', '10', undefined, { kind: 'agent' }), loader('b1', root, 'xlsx'),
    span(child, 'member', '20', root, { kind: 'agent' }), loader('b2', child, 'pptx'),
    span(tool, 'download', '40', child, { kind: 'tool', 'otel.status_code': 'ERROR', output: 'timeout' }),
  ] };
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const artifact = { projectId: 'p', id: 'archive', revision: '1', digest, sizeBytes: 1 };
  async function imported(id: string, source: ObservationTraceDetail = team) {
    const evidence = findDebugEvidence(source, id, [], executionProjection);
    const report = makeTraceDiagnosisReport(evidence, new Date(0).toISOString(), 17);
    assert.equal(report.issues[0].spanId, tool);
    let run: DiagnosisRun | undefined;
    const methods: Pick<TraceDiagnosisRecords, 'latest' | 'save'> = {
      async latest() {
        return { id: 'debug', status: 'done', input: { evidence, snapshot: { artifact } }, result: { report, artifact } } as StoredNativeDebugJob;
      },
      async save(_context, _kind, _id, _subject, body) { run = body as DiagnosisRun; return body; },
    };
    const service = createNativeTraceDiagnosis({
      records: methods as TraceDiagnosisRecords, executionProjection,
    } as Parameters<typeof createNativeTraceDiagnosis>[0]);
    await service.importReport(context, id, report.generatedAt);
    assert.ok(run);
    return run;
  }
  const main = await imported(traceId);
  assert.equal(main.skills?.[0].name, 'xlsx');
  assert.equal(main.findings?.[0].skill, undefined);
  assert.equal(diagnosisRunCapabilities(main).skillOptimization.available, false);
  const member = await imported(traceId + ':' + child);
  assert.equal(member.findings?.[0].skill?.name, 'pptx');
  assert.equal(diagnosisRunCapabilities(member).skillOptimization.available, true);

  const citation = (spanId: string) => JSON.stringify([
    { actionContent: 'Download file', coverage: 'partial', guidance: 'Retry the download.', spanId },
  ]);
  async function review(id: string, spanId: string, source: ObservationTraceDetail = team) {
    const evidence = findDebugEvidence(source, id, [], executionProjection);
    const methods: Pick<TraceDiagnosisRecords, 'claim' | 'settle'> = {
      async claim() { return { kind: 'skills', input: { evidence } } as StoredNativeDebugJob; },
      async settle() { return true; },
    };
    let prompt = '';
    const service = createNativeTraceDiagnosis({
      records: methods as TraceDiagnosisRecords, executionProjection,
      async complete(_context, text) { prompt = text; return { text: citation(spanId) }; },
      reportError(error) { throw error; },
    } as Parameters<typeof createNativeTraceDiagnosis>[0]);
    assert.equal(await service.workOnce(context), true);
    return prompt;
  }
  await assert.rejects(review(traceId, tool), /invalid or ungrounded/);
  const parentLoad = team.spans[1].spanId;
  const parentPrompt = await review(traceId, parentLoad);
  assert.ok(!parentPrompt.includes(child) && !parentPrompt.includes(tool) && !parentPrompt.includes(team.spans[3].spanId));
  assert.ok((await review(traceId + ':' + child, tool)).includes(tool));
  const noisy = (owner: string) => ({ ...team, spans: [...team.spans, ...Array.from({ length: 24 }, (_, index) =>
    span(String(index + 1).padStart(16, '0'), 'details', '25', owner, { kind: 'tool', output: 'x'.repeat(400) }))] });
  assert.ok((await review(traceId, parentLoad, noisy(child))).includes(parentLoad));
  await assert.rejects(review(traceId, parentLoad, noisy(root)), /invalid or ungrounded/);

  const subject = 'openjiuwen.execution.subject.id';
  const leader = span(root, 'leader', '10', undefined, { kind: 'agent', [subject]: 'main' });
  const memberAgent = span(child, 'member', '20', root, { kind: 'agent', [subject]: 'B' });
  const action = (parent: string, owner?: string, kind = 'tool') => span(tool, 'read_file', '40', parent,
    { kind, 'otel.status_code': 'ERROR', output: 'timeout', ...(owner && { [subject]: owner }) });
  const batch = (...items: ObservationSpan[]) => ({ ...trace, spans: [leader, team.spans[1], ...items] });
  async function checkOwner(source: ObservationTraceDetail, allowed: boolean) {
    const prompt = await review(traceId, parentLoad, source);
    assert.equal(prompt.includes(tool), allowed);
    if (allowed) await review(traceId, tool, source);
    else await assert.rejects(review(traceId, tool, source), /invalid or ungrounded/);
    const run = await imported(traceId, source);
    assert.equal(run.findings?.[0].skill?.name, allowed ? 'xlsx' : undefined);
    assert.equal(diagnosisRunCapabilities(run).skillOptimization.available, allowed);
  }
  await t.test('pending tools stay on the timeline but cannot support the leader before or after the member arrives', async () => {
    const pending = action(child, 'B');
    await checkOwner(batch(pending), false);
    await checkOwner(batch(pending, memberAgent), false);
    await checkOwner(batch(action(child)), false);
    await checkOwner(batch(action(child), span(child, 'wrapper', '20', root)), true);
  });
  await t.test('a conflicting subject excludes ordinary tools, model calls and their descendants', async () => {
    await checkOwner(batch(action(root, 'B')), false);
    await checkOwner(batch(action(root, 'B', 'llm')), false);
    await checkOwner(batch(action(child), span(child, 'wrapper', '20', root, { [subject]: 'B' })), false);
    await checkOwner(batch(action(root, 'main')), true);
  });
  await t.test('a foreign wrapper cannot hide a leader load when an unrelated member arrives', async () => {
    const wrapper = span(child, 'wrapper', '20', root, { [subject]: 'B' });
    const unrelated = span('a7'.repeat(8), 'C', '25', root, { kind: 'agent', [subject]: 'C' });
    const retry = loader('b3', child, 'xlsx');
    const load = { ...retry, attributes: { ...retry.attributes, [subject]: 'main' } };
    const conflict = { ...load, attributes: { ...load.attributes, 'skill.version': 3 } };
    for (const members of [[], [unrelated]]) {
      const source = batch(wrapper, conflict, action(root, 'main'), ...members);
      assert.equal(findDebugEvidence(source, traceId, [], executionProjection).skill, undefined);
      assert.equal(diagnosisRunCapabilities(await imported(traceId, source)).skillOptimization.available, false);
      const single = { ...trace, spans: [leader, wrapper, load, action(root, 'main'), ...members] };
      const prompt = await review(traceId, tool, single);
      assert.ok(!prompt.includes(wrapper.spanId) && !prompt.includes(load.spanId));
      assert.equal((await imported(traceId, single)).findings?.[0].skill?.version, 2);
      await checkOwner(batch(wrapper, load, action(root, 'main'), ...members), true);
      await checkOwner(batch(wrapper, load, action(child), ...members), false);
    }
  });
  await t.test('an undeclared Jiuwen load follows its parent branch for version selection', async () => {
    const wrapper = span(child, 'wrapper', '20', root, { [subject]: 'B' });
    const inner = span('a6'.repeat(8), 'inner', '21', child);
    const load = loader('b3', inner.spanId, 'xlsx');
    for (const owner of [undefined, 'main', 'B']) {
      const call = owner ? { ...load, attributes: { ...load.attributes, [subject]: owner } } : load;
      const source = { ...trace, spans: [leader, wrapper, inner, call, action(root, 'main')] };
      const evidence = findDebugEvidence(source, traceId, [], executionProjection);
      assert.equal(evidence.skill?.name, owner === 'main' ? 'xlsx' : undefined);
      assert.equal(evidence.steps.find(step => step.spanId === load.spanId)?.outsideExecution, true);
      assert.equal(diagnosisRunCapabilities(await imported(traceId, source)).skillOptimization.available, owner === 'main');
    }
    const local = { ...wrapper, attributes: { [subject]: 'main' } };
    const own = { ...trace, spans: [leader, local, inner, load, action(root, 'main')] };
    assert.ok((await review(traceId, load.spanId, own)).includes(load.spanId));
  });
  await t.test('a delayed or nested declared Jiuwen load participates in version conflicts', async () => {
    const load = loader('b3', child, 'xlsx');
    const conflict = { ...load, attributes: { ...load.attributes, [subject]: 'main', 'skill.version': 3,
      'skill.digest': 'sha256:' + 'b'.repeat(64) } };
    const foreign = loader('a3', root, 'pptx');
    const unrelated = span('a7'.repeat(8), 'C', '25', root, { kind: 'agent', [subject]: 'C' });
    for (const parents of [[], [unrelated], [span(child, 'wrapper', '20', root, { [subject]: 'main' })],
      [{ ...foreign, attributes: { ...foreign.attributes, [subject]: 'B' } }]]) {
      const source = batch(conflict, action(root, 'main'), ...parents);
      assert.equal(findDebugEvidence(source, traceId, [], executionProjection).skill, undefined);
      assert.equal(diagnosisRunCapabilities(await imported(traceId, source)).skillOptimization.available, false);
    }
    await checkOwner(batch({ ...conflict, attributes: { ...conflict.attributes, [subject]: 'B' } }, action(root)), true);
    await checkOwner(batch({ ...load, attributes: { ...load.attributes, [subject]: 'main' } }, action(root)), true);
    await checkOwner(batch(conflict, span(child, 'independent', '20', root, { kind: 'agent' }), action(root)), true);
  });
  await t.test('only matching steps consume the 200-step Jiuwen review budget', async () => {
    for (const count of [197, 198, 1000]) {
      const calls = Array.from({ length: count }, (_, i) =>
        span(String(i + 1).padStart(16, '0'), 'read', '25', child, { kind: 'tool' }));
      const source = batch(memberAgent, ...calls);
      const evidence = findDebugEvidence(source, traceId, [], executionProjection);
      assert.equal(evidence.totalSteps, count + 3);
      assert.equal(evidence.steps.length, 200);
      assert.equal(evidence.steps.some(step => step.spanId === parentLoad), count === 197);
      const prompt = await review(traceId, parentLoad, source);
      assert.ok(prompt.includes(parentLoad) && !prompt.includes(calls[0].spanId));
      await assert.rejects(review(traceId, calls[0].spanId, source), /invalid or ungrounded/);
    }
    const other = loader('b3', root, 'pptx');
    const failedLoads = Array.from({ length: 200 }, (_, i) => span(String(i + 1).padStart(16, '0'),
      other.name, '25', root, { ...other.attributes, 'otel.status_code': 'ERROR' }));
    const late = batch(...failedLoads);
    assert.ok(!(await review(traceId, parentLoad, late)).includes(failedLoads[0].spanId));
    await assert.rejects(review(traceId, failedLoads[0].spanId, late), /invalid or ungrounded/);
  });
  await t.test('a Jiuwen child does not switch its OpenCode parent to Jiuwen review rules', async () => {
    const parent = span(root, 'main', '10', undefined, { kind: 'agent', 'service.name': 'opencode',
      'skill.name': 'xlsx', 'skill.version': 2, 'skill.digest': digest });
    const foreign = { ...team, spans: [parent, memberAgent, team.spans[3], action(root)] };
    assert.ok((await review(traceId, tool, foreign)).includes(tool));
    assert.equal((await imported(traceId, foreign)).findings?.[0].skill?.name, 'xlsx');
    const extra = Array.from({ length: 200 }, (_, i) => span(String(i + 1).padStart(16, '0'), 'read', '25', child));
    assert.equal(findDebugEvidence({ ...foreign, spans: [...foreign.spans, ...extra] }, traceId, [], executionProjection).skillSample, undefined);
  });

  for (const [fields, linked] of [
    [{ kind: 'tool', 'otel.status_code': 'ERROR', 'gen_ai.tool.call.arguments': '{}' }, false],
    [{ kind: 'tool', 'otel.status_code': 'ERROR', 'skill.name': 'xlsx', 'gen_ai.tool.call.arguments': '{"skill_name":"pptx"}' }, false],
    [{ 'skill.name': 'pptx' }, false],
    [{ 'skill.name': 'xlsx' }, true],
    [{ 'skill.name': 'xlsx', 'skill.version': 1 }, false],
    [{ 'skill.name': 'xlsx', 'skill.digest': 'sha256:' + 'd'.repeat(64) }, false],
    [{}, false],
  ] as const) {
    const failed = span(tool, 'skill_tool', '20', root, {
      kind: 'skill', 'service.name': 'jiuwenswarm-agent', 'gen_ai.tool.name': 'skill_tool', ...fields,
      'gen_ai.tool.call.result': '{"success":false,"error":"not found"}',
    });
    const source = { ...trace, spans: [team.spans[0], failed, loader('b1', root, 'xlsx')] };
    const run = await imported(traceId, source);
    assert.equal((await review(traceId, source.spans[2].spanId, source)).includes(tool), linked);
    if (linked) await review(traceId, tool, source);
    else await assert.rejects(review(traceId, tool, source), /invalid or ungrounded/);
    assert.deepEqual(run.skills, [{ name: 'xlsx', version: 2, digest }]);
    assert.equal(run.findings?.length, 1);
    assert.deepEqual(run.findings[0].skill, linked ? run.skills[0] : undefined, JSON.stringify(fields));
    assert.equal(diagnosisRunCapabilities(run).skillOptimization.available, linked);
  }
});

test('an ambiguous native subagent cannot derive a formal Skill from one tool span', () => {
  const native = { ...trace, spans: [
    span(root, 'main', '10', undefined, { kind: 'agent' }),
    span(child, 'subagent', '20', root, { kind: 'agent', 'agent_insight.skill.binding_unverified': true }),
    span(tool, 'skill', '30', child, { kind: 'tool', 'skill.name': 'status', 'skill.version': 3,
      'agent_insight.skill.content_sha256': 'a'.repeat(64) }),
  ] };
  const observed = findDebugEvidence(native, traceId + ':' + child, [], executionProjection);
  assert.equal(observed.skill, undefined);
});

test('model hypotheses must refer to an archived span and cannot invent evidence', () => {
  const evidence = findDebugEvidence(trace, traceId, [], executionProjection);
  const unsupported = { spanId: 'f1'.repeat(8), summary: 'unlikely', guidance: 'check the caller', severity: 'high' };
  assert.throws(() => parseModelFindings(JSON.stringify({ findings: [unsupported] }), evidence), /invalid or ungrounded/);
  const findings = parseModelFindings(JSON.stringify({ findings: [{ ...unsupported, spanId: tool }] }), evidence);
  assert.match(findings[0].evidence, /database timeout/);
  assert.equal(findings[0].supplementalEvidence?.[0].anchors[0].spanId, tool);
});

test('Skill review keeps its summary and derives improvement evidence from the reviewed steps', () => {
  const evidence = findDebugEvidence(trace, traceId, [], executionProjection);
  const at = new Date(0).toISOString();
  const steps = [
    { actionContent: 'Check order status', coverage: 'partial', spanId: tool, guidance: 'Handle the lookup timeout.' },
    { actionContent: 'Confirm the order state before replying', coverage: 'missing', guidance: 'Add a confirmation step.' },
  ];
  const suggestion = {
    category: 'Failure handling', severity: 'high', summary: 'Incomplete order lookup',
    improvementSuggestion: 'Require confirmation after retrying the lookup.', steps: [1, 2],
  };
  const report = { summary: 'The lookup ran without confirming the order state.', steps, suggestions: [suggestion] };
  const result = parseSkillReview(JSON.stringify(report), evidence, at);
  assert.equal(result.reasonText, report.summary);
  assert.deepEqual(result.skillSuggestions, [{
    category: suggestion.category, severity: suggestion.severity, summary: suggestion.summary,
    improvementSuggestion: suggestion.improvementSuggestion,
    evidence: 'Check order status — lookup (' + tool + ')\nConfirm the order state before replying — No matching step was identified in the selected evidence.',
  }]);
  assert.throws(() => parseSkillReview(JSON.stringify({ ...report, suggestions: [{ ...suggestion, steps: [3] }] }), evidence, at),
    /invalid or ungrounded/);
  assert.deepEqual(parseSkillReview(JSON.stringify(steps), evidence, at).skillSuggestions, []);
});

test('Agent Debug verifies an attested SKILL.md before binding the archived run or starting Skills review', async () => {
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const content = '---\nname: checkout\nversion: 4\n---\n\nCheck the order.\n';
  const contentHash = createHash('sha256').update(content).digest('hex');
  let recordedHash: string | undefined = contentHash;
  let recordedDigest: string | undefined;
  let catalogContent = content + 'Changed locally.';
  const jobs: StoredNativeDebugJob[] = [];
  const methods = {
    async previouslySubmitted() { return undefined; },
    async submit(_context, kind, input) {
      const job = { id: `job-${jobs.length + 1}`, kind, status: 'queued', input: input.input } as StoredNativeDebugJob;
      jobs.push(job);
      return job;
    },
  } satisfies Pick<TraceDiagnosisRecords, 'previouslySubmitted' | 'submit'>;
  const archived = { projectId: 'p', id: 'trace-archive', revision: '1', digest: 'sha256:fixture', sizeBytes: 1 };
  const catalogDigest = 'sha256:' + 'a'.repeat(64);
  const service = createNativeTraceDiagnosis({ records: methods as TraceDiagnosisRecords, executionProjection,
    observation: {
      async getTraceDetail() {
        if (recordedDigest) return { ...trace, spans: [
          span(root, 'main', '10', undefined, { kind: 'agent' }),
          span(tool, 'skill_tool', '20', root, { kind: 'skill', 'service.name': 'jiuwenswarm-agent',
            'gen_ai.tool.name': 'skill_tool', 'skill.name': 'checkout', 'skill.version': 4, 'skill.digest': recordedDigest }),
        ] };
        return { ...trace, spans: trace.spans.map(item => item.spanId === root ? { ...item, attributes: {
          ...item.attributes, 'skill.name': 'checkout', 'skill.version': 4,
          ...(recordedHash && { 'agent_insight.skill.content_sha256': recordedHash }),
        } } : item) };
      },
      async freeze() { return { traceId, revision: trace.revision, artifact: archived }; },
    } as Parameters<typeof createNativeTraceDiagnosis>[0]['observation'],
    archive: { async reliability() { return { faults: [] }; } } as Parameters<typeof createNativeTraceDiagnosis>[0]['archive'],
    artifacts: {} as Parameters<typeof createNativeTraceDiagnosis>[0]['artifacts'],
    async readSkill(_context, name, version) {
      assert.equal(name, 'checkout');
      assert.equal(version, 4);
      return { content: catalogContent, skill: { digest: catalogDigest } };
    },
    async readSkillDigest(_context, _name, _version, expectedHash) {
      assert.equal(recordedDigest, undefined, 'Review should use the digest returned with the catalog content');
      return createHash('sha256').update(catalogContent).digest('hex') === expectedHash ? catalogDigest : undefined;
    },
    reportError(failure) { throw failure; },
  });
  const options = { force: false, key: 'skill-proof' };
  await assert.rejects(service.submitSkills(context, traceId, options), error =>
    (error as { definition?: { code?: string } }).definition?.code === 'TRACE_DIAGNOSIS_SKILL_CONTENT_MISMATCH');
  await service.submitDebug(context, traceId, options);
  assert.equal((jobs[0].input as { evidence: { skill?: unknown } }).evidence.skill, undefined);
  catalogContent = content;
  await service.submitSkills(context, traceId, options);
  assert.equal((jobs[1].input as { skillContent?: string }).skillContent, content);
  await service.submitDebug(context, traceId, options);
  assert.deepEqual((jobs[2].input as { evidence: { skill: unknown } }).evidence.skill, { name: 'checkout', version: 4, digest: catalogDigest });
  recordedHash = undefined;
  await service.submitSkills(context, traceId, options);
  assert.equal((jobs[3].input as { skillContent?: string }).skillContent, content);

  recordedDigest = 'sha256:' + 'b'.repeat(64);
  await assert.rejects(service.submitSkills(context, traceId, options), error =>
    (error as { definition?: { code?: string } }).definition?.code === 'TRACE_DIAGNOSIS_SKILL_CONTENT_MISMATCH');
  assert.equal(jobs.length, 4, 'A different version snapshot cannot be reviewed even when SKILL.md is unchanged');
  recordedDigest = catalogDigest;
  await service.submitSkills(context, traceId, options);
  assert.equal((jobs[4].input as { skillContent?: string }).skillContent, content);
});


test('Diagnosis saves anchored model progress before archiving and resumes it without another model call', async () => {
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const first = new AbortController();
  const job: StoredNativeDebugJob = {
    id: 'diagnosis-1', ownerId: 'owner', subjectId: traceId, kind: 'debug', status: 'running',
    requestId: 'r', leaseToken: 'lease', createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z', finishedAt: undefined,
    input: { evidence: findDebugEvidence(trace, traceId, [], executionProjection) }, result: undefined, error: undefined,
  };
  const saved = {
    async claim() { return job; },
    async latest() { return job; },
    async progress(_context, _job, result) { job.result = result; return true; },
    async settle(_context, _job, result) { job.result = result; job.status = 'done'; return true; },
  } satisfies Pick<TraceDiagnosisRecords, 'claim' | 'latest' | 'progress' | 'settle'>;
  let completions = 0;
  let beforeArchive: Awaited<ReturnType<ReturnType<typeof createNativeTraceDiagnosis>['getDebug']>> | undefined;
  const diagnosis = createNativeTraceDiagnosis({
    records: saved as TraceDiagnosisRecords, executionProjection,
    observation: {} as Parameters<typeof createNativeTraceDiagnosis>[0]['observation'],
    archive: {} as Parameters<typeof createNativeTraceDiagnosis>[0]['archive'],
    artifacts: {
      async put() {
        beforeArchive ??= await diagnosis.getDebug(context, traceId);
        first.abort();
        return { projectId: 'p', id: 'archive', revision: '1', digest: 'sha256:fixture', sizeBytes: 1 };
      },
      async read() { throw Error('Unexpected artifact read'); },
      async remove() {},
    },
    async readSkill() { throw Error('Unexpected Skill read'); },
    async complete() {
      completions++;
      return { text: JSON.stringify({ findings: [{ spanId: tool, summary: 'Check the lookup timeout.', guidance: 'Confirm database health.', severity: 'high' }] }) };
    },
    reportError(failure) { throw failure; },
  });
  assert.equal(await diagnosis.workOnce({ ...context, signal: first.signal }), true);
  assert.equal(beforeArchive?.report, null);
  const result = beforeArchive?.progress?.events.find(event => event.kind === 'analysis');
  assert.equal(result?.summary, 'Check the lookup timeout.');
  assert.equal(result?.refs?.[0].spanId, tool);
  assert.equal(await diagnosis.workOnce(context), true);
  assert.equal(completions, 1);
  const completed = await diagnosis.getDebug(context, traceId);
  assert.ok(completed.report);
  assert.deepEqual(completed.progress, beforeArchive?.progress);
});

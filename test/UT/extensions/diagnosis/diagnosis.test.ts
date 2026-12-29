import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTraceDiagnosisAnalyzer, validDiagnosisCommand } from '../../../../extensions/diagnosis/analyzers/diagnosis';
import { spanBundle as coreBundle } from '../../../../packages/core/diagnosis/application/trace-diagnosis-source';
import { spanBundle } from '../../../../extensions/diagnosis/analyzers/diagnosis/span-bundle';
import { adaptTraceDiagnosisAnalyzer, createTeamEvidencePlugin } from '../../../../extensions/diagnosis/analyzers/diagnosis/plugin';
import { caseDiagnosisContext } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import { collectDiagnosisSkills, resolveDiagnosisSkill } from '../../../../packages/core/diagnosis/application/analyze-trace';
import { diagnosisRunCapabilities } from '../../../../packages/core/diagnosis/application/diagnosis-optimization-evidence';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { createToolAgentRuntime } from '../../../../packages/core/foundation/agent-runtime/adapters/tool-agent';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createLogRedactor } from '../../../../packages/core/foundation/common/logging/safe-log-details';
import { context, traceId, spans, protocolModel } from '../../../support/diagnosis/pr711-model';

const logger={log() {}};
const analyzer=(mode:'empty'|'finding'|'invalid-quote', resume = false)=>{
  const model=protocolModel(mode, resume);
  return {model,analyzer:createTraceDiagnosisAnalyzer({logger,instanceId:'unit',
    runtime:createToolAgentRuntime({complete:model.complete,logger,instanceId:'unit'})})};
};
test('v2 Span adaptation retains original span IDs, parent agents and untruncated source content',()=>{
  const bundle=spanBundle(traceId,spans);
  const interactions=bundle.executions[0].session.interactions;
  assert.equal(bundle.executions.length,1);
  assert.equal(interactions[0].content,'Export all three rows.');
  assert.equal(interactions[2]._source_span,spans[2].spanId);
  const session = [
    { ...spans[0], attributes: { kind: 'agent', 'agent_insight.session_root': true, input: '3 items', output: '66' } },
    { ...spans[1], attributes: { role: 'user', input: '3 items', output: '103', 'agent_insight.session_turn': true } },
    { ...spans[2], attributes: { role: 'user', content: 'Return one', output: '66', 'agent_insight.session_turn': true } },
    { ...spans[3], attributes: { kind: 'llm', requestMessages: [{ role: 'user', content: '3 items' }], output: '66' } },
  ];
  for (const adapt of [spanBundle, coreBundle]) {
    const rows = adapt(traceId, session).executions[0].session.interactions;
    assert.deepEqual(rows.filter(row => row.role === 'user').map(row => row.content), ['3 items', 'Return one']);
    assert.deepEqual(rows.filter(row => row.role === 'assistant').map(row => row.content), ['66']);
  }
  const evidence = [
    { ...session[0], attributes: { kind: 'agent', output: 'repeated answer' } },
    session[1], { ...session[2], attributes: { role: 'system', content: 'system instructions' } },
    { ...session[3], attributes: { 'gen_ai.operation.name': 'chat', output: '66' } },
    { ...session[3], spanId: 'fe'.repeat(8), parentSpanId: session[3].spanId,
      attributes: { 'openjiuwen.trajectory.record.kind': 'reasoning', 'gen_ai.output.messages': 'thought' } },
    { ...session[3], spanId: 'fb'.repeat(8), attributes: { kind: 'llm', 'agent_insight.model.aggregate': true, output: '66' } },
    { ...session[3], spanId: 'fa'.repeat(8), attributes: { 'gen_ai.operation.name': 'execute_tool', output: '66' } },
  ];
  for (const adapt of [spanBundle, coreBundle]) {
    const [legacy] = adapt(traceId, [
      { ...session[0], attributes: { 'gen_ai.operation.name': 'invoke_agent', 'openjiuwen.trajectory.record.kind': 'turn', input: 'order?' } },
      { ...session[3], attributes: { 'gen_ai.operation.name': 'chat', requestMessages: [{ role: 'user', parts: [{ content: 'context' }] }], output: '66' } },
    ]).executions;
    assert.deepEqual(legacy.session.interactions.map(row => row.content), ['order?', '66']);
    const [node] = adapt(traceId, evidence).executions;
    assert.equal(node.execution.llmCallCount, 1);
    assert.equal(node.session.interactions.find(i => i.role === 'system')?.content, 'system instructions');
    assert.deepEqual(node.session.interactions.filter(i => i.role === 'assistant' && !i.tool_calls)
      .map(i => [i.content, i.reasoning_content]), [['66', 'thought']]);
  }
  const noUser=spanBundle(traceId,[{...spans[0],attributes:{kind:'agent',query:'Metadata is not user evidence',output:'Recorded answer'}}]);
  assert.ok(noUser.executions[0].session.interactions.every(i=>i.role!=='user'));
  const long='original-'.repeat(50_000);
  assert.equal(spanBundle(traceId,[{...spans[0],attributes:{kind:'agent',output:long}}]).executions[0].session.interactions[0].content,long);
});
test('JavaScript stages publish a successful empty report',async()=>{
  const {analyzer:a}=analyzer('empty');const phases:string[]=[];
  const result=await a.analyze(context,{traceId,spans,anchors:[],publish:async phase=>{phases.push(phase);}});
  assert.equal(result.artifacts.validation?.passed,true);
  assert.deepEqual(result.artifacts.output,[]);
  assert.deepEqual(phases,['prepare','profile','scan','verify']);
});
test('original verification accepts a nonempty report with independent retrieval, early exclusion, all causal roles and corrections',async()=>{
  const {analyzer:a,model}=analyzer('finding');
  const result=await a.analyze(context,{traceId,spans,anchors:[]});
  assert.equal(result.artifacts.validation?.passed,true);
  assert.equal(model.delegates,2);
  assert.equal(result.artifacts.output?.[0].fm_list[0].fm_type,'plan.req_omission');
  assert.equal(result.artifacts.review?.[1].level,'初筛排除');
  assert.equal(result.artifacts.trajectory?.events[2].meta?.source_refs?.[0].spanId,spans[2].spanId);
  const resumed = await analyzer('finding', true).analyzer.analyze(context, {
    traceId, spans, anchors: [], savedScan: JSON.parse(JSON.stringify(result.artifacts.scan)),
  });
  assert.deepEqual(resumed.artifacts.scan, result.artifacts.scan);
  assert.deepEqual(resumed.artifacts.output, result.artifacts.output);
  assert.equal(resumed.artifacts.validation?.passed, true);
});
test('invented quotations fail original verification and never publish a final validated result',async()=>{
  const model=protocolModel('invalid-quote');let feedbackSeen=false;const published:string[]=[];
  const a=createTraceDiagnosisAnalyzer({logger,instanceId:'unit',
    runtime:createToolAgentRuntime({logger,instanceId:'unit',async complete(context,prompt){
      if(prompt.includes('output[0].fm_list[0].evidence[0]'))feedbackSeen=true;
      return model.complete(context,prompt);
    }})});
  await assert.rejects(a.analyze(context,{traceId,spans,anchors:[],publish:async phase=>{published.push(phase);}}),
    error=>error instanceof ApplicationError&&error.definition.code==='AGENT_RUNTIME_REPEATED_TOOL_FAILURE');
  assert.ok(!published.includes('verify'));
  assert.equal(feedbackSeen,true);
});
test('nested application error codes remain searchable while raw validation text stays redacted',()=>{
  const cause=new ApplicationError({code:'TRACE_DIAGNOSIS_VALIDATION_FAILED',category:'invalid-content',safeMessage:'private trace body',retryable:false});
  const error=new ApplicationError({code:'AGENT_RUNTIME_REPEATED_TOOL_FAILURE',category:'upstream-failure',safeMessage:'Failed',retryable:true},{cause});
  const log=JSON.stringify(createLogRedactor().redact({error}));
  assert.match(log,/TRACE_DIAGNOSIS_VALIDATION_FAILED/);assert.doesNotMatch(log,/private trace body/);
});

test('imported nested tool calls survive normalization and native projected tool calls are not duplicated',()=>{
  const root={...spans[0],attributes:{executionId:'original',query:'metadata only'}};
  const child={...spans[1],spanId:'child',attributes:{executionId:'child-original'},name:'child-agent'};
  const raw={...spans[2],parentSpanId:'child',attributes:{role:'assistant',content:'Checking',interaction:{tool_calls:[{id:'call',function:{name:'lookup',arguments:'{}'},state:'error',output:'original failure'}]}}};
  const imported=spanBundle(traceId,[root,child,raw]);
  assert.equal(imported.executions.length,2);
  assert.equal(imported.executions[1].execution.parentExecutionId,imported.executions[0].execution.id);
  assert.deepEqual(imported.executions[1].session.interactions[0].tool_calls,raw.attributes.interaction.tool_calls);
  const projected={...spans[3],parentSpanId:'child',attributes:{kind:'tool','gen_ai.tool.call.id':'call','gen_ai.tool.name':'lookup','gen_ai.tool.call.result':'original failure','otel.status_code':'ERROR'}};
  const native=spanBundle(traceId,[root,child,raw,projected]);
  assert.equal(native.executions[1].session.interactions.flatMap(i=>i.tool_calls??[]).length,1);
});

test('Jiuwen skill_tool stays a named call on its owning agent in both diagnosis bundles', () => {
  const root = { ...spans[0], attributes: { kind: 'agent' } };
  const member = { ...spans[1], attributes: { kind: 'agent' } };
  const model = { ...spans[2], parentSpanId: member.spanId, attributes: { kind: 'llm', output: 'answer' } };
  const loader = { ...spans[3], parentSpanId: model.spanId, name: 'execute_tool skill_tool', attributes: {
    kind: 'skill', 'service.name': 'jiuwenswarm-agent', 'gen_ai.tool.name': 'skill_tool', 'gen_ai.tool.call.id': 'load-1',
    'gen_ai.tool.input': '[[{"skill_name":"xlsx"}],{}]', 'gen_ai.tool.output': 'Workbook instructions',
    'skill.name': 'xlsx', 'skill.version': 2,
  } };
  const ordinary = { ...loader, spanId: 'read', name: 'read_file', attributes: { kind: 'tool', 'gen_ai.tool.name': 'read_file' } };
  const independent = { ...loader, spanId: 'standalone', name: 'other', attributes: { kind: 'skill' } };
  for (const project of [coreBundle, spanBundle]) {
    const foreign = { ...loader, parentSpanId: root.spanId, attributes: {
      ...loader.attributes, 'service.name': 'other-runtime', executionId: 'separate-skill',
    } };
    const independentSkill = project(traceId, [root, foreign]);
    assert.deepEqual(independentSkill.executions.map(e => e.execution.taskId), [root.spanId, foreign.spanId]);
    assert.equal(independentSkill.executions[0].session.interactions.some(i => i.tool_calls), false);
    for (const agents of [[member], [root, member]]) {
      const bundle = project(traceId, [...agents, model, loader, ordinary, independent]);
      assert.deepEqual(bundle.executions.map(e => e.execution.taskId), [...agents.map(a => a.spanId), independent.spanId]);
      const owner = bundle.executions.find(e => e.execution.taskId === member.spanId)!;
      assert.equal(owner.execution.llmCallCount, 1);
      const row = owner.session.interactions.find(i => i.spanId === loader.spanId)!;
      assert.equal(row.trace_kind, 'tool');
      assert.deepEqual(row.tool_calls, [{ id: 'load-1', type: 'function', state: 'success',
        function: { name: 'skill_tool', arguments: loader.attributes['gen_ai.tool.input'] },
        output: 'Workbook instructions', skill: { name: 'xlsx', version: 2 } }]);
      assert.equal(owner.session.interactions.filter(i => i.tool_calls).length, 2);
      assert.equal(bundle.executions.flatMap(e => e.session.interactions).filter(i => i.spanId === loader.spanId).length, 1);
    }
    const simple = project(traceId, [root, { ...loader, parentSpanId: root.spanId, attributes: {
      kind: 'skill', 'service.name': 'jiuwenswarm-agent', 'gen_ai.tool.name': 'skill_tool', 'gen_ai.tool.call.arguments': '{"skill_name":"xlsx"}',
      'gen_ai.tool.call.result': 'loaded', 'skill.name': 'xlsx',
    } }]);
    assert.equal(simple.executions.length, 1);
    assert.equal(simple.executions[0].execution.llmCallCount, 0);
    assert.deepEqual(simple.executions[0].session.interactions[0].tool_calls, [{ id: loader.spanId, type: 'function',
      state: 'success', function: { name: 'skill_tool', arguments: '{"skill_name":"xlsx"}' }, output: 'loaded', skill: { name: 'xlsx' } }]);
  }
  assert.equal(loader.attributes.kind, 'skill');
});

const baseline = { name: 'xlsx', version: 2, digest: 'sha256:' + 'a'.repeat(64) };
const root = { ...spans[0], attributes: { kind: 'agent', requestMessages: spans[0].attributes.requestMessages } };
const load = (id: string, parentSpanId: string, name: string, success: boolean, pinned = true): ObservationSpan => ({
  ...spans[1], spanId: id.repeat(16), parentSpanId, name: 'execute_tool skill_tool',
  startTimeUnixNano: id === '2' ? spans[1].startTimeUnixNano : '1700000003600000000', endTimeUnixNano: '1700000003700000000',
  attributes: { kind: 'skill', 'service.name': 'jiuwenswarm-agent', 'gen_ai.tool.name': 'skill_tool',
    'gen_ai.tool.call.arguments': JSON.stringify({ skill_name: name }),
    'gen_ai.tool.call.result': JSON.stringify(success ? { success } : { success, error: 'not found' }),
    'skill.name': name, ...(pinned && { 'skill.version': baseline.version, 'skill.digest': baseline.digest }) },
});
async function diagnoseRun(source: ObservationSpan[], quote = 'Use only the first page.', spanId?: string,
  readDigest?: (modelCalls: number) => string, dispatched?: typeof baseline, selectedTrace = traceId) {
  const model = protocolModel('finding');
  const runtime = createToolAgentRuntime({ logger, instanceId: 'unit', async complete(ctx, prompt) {
    const response = await model.complete(ctx, prompt);
    return { text: response.text.replaceAll('Use only the first page.', quote) };
  } });
  const plugin = adaptTraceDiagnosisAnalyzer(createTraceDiagnosisAnalyzer({ logger, instanceId: 'unit', runtime }),
    () => ({ traceId, spanId }), async (ctx, selected) => (await Promise.all(collectDiagnosisSkills(selected)
      .map(skill => resolveDiagnosisSkill(ctx, skill, readDigest
        ? async (_ctx, _name, _version, hash) => hash === undefined || hash === 'c'.repeat(64) ? readDigest(model.calls) : undefined
        : undefined)))).filter(skill => skill !== undefined));
  const scopes: unknown[] = [];
  const result = await plugin.analyze(context, { protocolVersion: 1, executionId: spanId ? traceId + ':' + spanId : traceId, options: {},
    ...(dispatched && { contexts: [caseDiagnosisContext({ experimentId: 'wb-native-exp-selected', caseId: 'order',
      traceId: selectedTrace, traceRevision: '1', skill: dispatched, inputHash: 'input', interactionCount: 3,
      input: 'Export all three rows.', actualOutput: 'Exported two rows.', referenceOutput: null,
      results: [{ id: 'match', evaluator: 'match', score: 0 }] })] }),
    evidence: [{ traceId, artifact: { id: 'trace', revision: '1', digest: baseline.digest } }] }, {
    async readEvidence() { return { format: 'agent-insight.trace-bundle', version: 2, traceId, spans: source }; },
    async publish(event) {
      if (event.type === 'stage') scopes.push(event.details?.executionScope);
    },
  });
  assert.equal(result.findings.length, 1);
  return { ...result, scopes };
}
async function diagnose(...args: Parameters<typeof diagnoseRun>) {
  return (await diagnoseRun(...args)).findings[0].skill;
}

test('case diagnosis uses a verified dispatched Skill only for its own trace and respects conflicting trace evidence', async () => {
  const unbound = [root, ...spans.slice(1)];
  const withDispatch = (source: ObservationSpan[], selectedTrace = traceId) =>
    diagnose(source, undefined, undefined, undefined, baseline, selectedTrace);
  assert.deepEqual(await withDispatch(unbound), baseline);
  assert.equal(await withDispatch(unbound, 'another-trace'), undefined);
  assert.equal(await withDispatch(spans), undefined);
  assert.equal(await withDispatch([{ ...root, attributes: { ...root.attributes, 'agent_insight.skill.binding_unverified': true } },
    ...spans.slice(1)]), undefined);
});

test('default diagnosis keeps the root cause and all quoted evidence with the selected Agent', async () => {
  const child = { ...spans[1], spanId: '5'.repeat(16), name: 'member', attributes: { kind: 'agent' },
    startTimeUnixNano: '1700000000500000000', endTimeUnixNano: '1700000003900000000' };
  const childLoad = load('6', child.spanId, 'xlsx', true);
  const rootLoad = load('7', root.spanId, 'xlsx', true);
  const independent = { ...child, spanId: '7'.repeat(16), name: 'execute_skill xlsx', startTimeUnixNano: '1700000000100000000',
    attributes: { kind: 'skill', 'gen_ai.operation.name': 'execute_skill', requestMessages: root.attributes.requestMessages,
      'skill.name': baseline.name, 'skill.version': baseline.version, 'skill.digest': baseline.digest } };
  const host = { ...root, attributes: { kind: 'agent' } };
  const members = [host, independent, child];
  const own = spans.slice(1).map(span => ({ ...span, parentSpanId: independent.spanId }));
  const unbound = { ...childLoad, attributes: { 'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': 'skill_tool', 'gen_ai.tool.call.arguments': '{}', 'gen_ai.tool.call.result': '{"success":false,"error":"not found"}' } };
  assert.deepEqual(await diagnose([...members, ...own]), baseline);
  assert.deepEqual(await diagnose([...members, ...own, unbound]), baseline);
  const { 'skill.digest': _digest, ...versionOnly } = independent.attributes;
  const snapshot = await diagnose([host, { ...independent, attributes: versionOnly }, child, ...own, unbound],
    undefined, undefined, calls => calls ? 'sha256:' + 'b'.repeat(64) : baseline.digest);
  assert.deepEqual(snapshot, baseline, 'resolve the standalone Skill before model calls');
  const nested = (name: string, version: number, selected?: string) => {
    const inner = load('6', independent.spanId, name, true);
    return diagnose([host, independent, ...own, { ...inner, attributes: { ...inner.attributes, 'skill.version': version } }],
      undefined, selected);
  };
  for (const selected of [undefined, independent.spanId]) {
    assert.equal(await nested('xlsx', 1, selected), undefined, selected ?? 'whole trace');
    assert.equal(await nested('pdf', 1, selected), undefined, selected ?? 'whole trace');
    assert.deepEqual(await nested('xlsx', 2, selected), baseline, selected ?? 'whole trace');
  }
  const split = [own[0], ...own.slice(1).map(s => ({ ...s, parentSpanId: child.spanId }))];
  assert.equal(await diagnose([...members, ...split, unbound]), undefined);
  const secondSkill = { ...child, attributes: { ...independent.attributes, requestMessages: [] } };
  assert.equal(await diagnose([host, independent, secondSkill, ...split, unbound]), undefined);
  assert.equal(await diagnose([...members, { ...own[0], attributes: unbound.attributes }, ...own.slice(1)], 'not found'), undefined);
  const subject = 'openjiuwen.execution.subject.id';
  const leader = { ...host, attributes: { ...host.attributes, [subject]: 'lead',
    'openjiuwen.execution.subject.kind': 'team_leader' } };
  const auditor = { ...independent, attributes: { kind: 'agent', [subject]: 'auditor',
    'openjiuwen.execution.subject.kind': 'team_member', 'openjiuwen.execution.subject.parent_id': 'lead',
    requestMessages: root.attributes.requestMessages } };
  const auditCall = load('6', auditor.spanId, 'xlsx', true);
  const collector = { ...child, attributes: { ...auditor.attributes, [subject]: 'collector', requestMessages: [] } };
  const collectCall = load('8', collector.spanId, 'collect', true);
  const checkMember = async (crossTrace: boolean, unverified: boolean) => {
    const nativeId = crossTrace ? 'a'.repeat(32) : traceId;
    const agent = { ...auditor, traceId: nativeId, parentSpanId: crossTrace ? undefined : leader.spanId };
    const loader = { ...auditCall, traceId: nativeId, attributes: { ...auditCall.attributes, [subject]: 'auditor',
      ...(unverified && { 'agent_insight.skill.binding_unverified': true }) } };
    const event = { ...loader, spanId: 'b'.repeat(16), startTimeUnixNano: '1700000003800000000',
      endTimeUnixNano: '1700000003900000000', attributes: { [subject]: 'auditor', kind: 'tool', 'gen_ai.tool.name': 'receipt' } };
    const rows = [agent, loader, event];
    const point = { label: 'receipt', score: 0, evidence: { json: { check: { tool: 'receipt' },
      spanId: event.spanId, subjectId: 'auditor', traceId: nativeId, rootTraceId: traceId,
      traceRevision: 'child', teamRevision: 'team' } } };
    const snapshot = { traceId, traceRevision: 'root', experimentId: 'e', caseId: 'c', input: 'task', inputHash: 'hash',
      actualOutput: 'bad', referenceOutput: null, interactionCount: 1, results: [
        { id: 'b', evaluator: 'preset-team-checks', version: '1.0.0', score: 0, evidence: { points: [point] } },
      ] };
    const plugin = createTeamEvidencePlugin({ identify: () => ({ traceId }), resolveSkills: async () => [baseline] });
    const result = await plugin.analyze(context, { protocolVersion: 1, executionId: traceId, options: {},
      contexts: [caseDiagnosisContext(snapshot)],
      evidence: [{ traceId, artifact: { id: 'trace', revision: '1', digest: baseline.digest } }] }, {
      async readEvidence() { return { format: 'agent-insight.trace-bundle', version: 2, traceId,
        spans: crossTrace ? [leader] : [leader, ...rows],
        team: { revision: 'team', traceRevision: 'root', incomplete: false,
          members: crossTrace ? [{ traceId: nativeId, revision: 'child', spans: rows }] : [] } }; },
      async publish() {},
    });
    return result.findings[0].skill;
  };
  for (const crossTrace of [false, true]) {
    assert.deepEqual(await checkMember(crossTrace, false), baseline);
    assert.equal(await checkMember(crossTrace, true), undefined);
  }
  const teamRun = await diagnoseRun([leader, auditor, ...own, auditCall, collector, collectCall]);
  assert.deepEqual([...new Set(teamRun.scopes)], ['team']);
  const noLoads = await diagnoseRun([leader, auditor, ...own]);
  assert.deepEqual([...new Set(noLoads.scopes)], ['team']);
  const memberRun = await diagnoseRun([leader, auditor, ...own, auditCall], undefined, auditor.spanId);
  assert.deepEqual([...new Set(memberRun.scopes)], [undefined]);
  assert.deepEqual(teamRun.skills, [baseline, { ...baseline, name: 'collect' }]);
  assert.deepEqual(teamRun.findings[0].skill, baseline);
  const duplicated = { ...collector, attributes: { ...collector.attributes, [subject]: 'auditor' } };
  assert.equal(await diagnose([leader, auditor, ...own, auditCall, duplicated, collectCall]), undefined);
  assert.equal(await diagnose([leader, auditor, ...own, { ...auditCall, attributes: {
    ...auditCall.attributes, 'agent_insight.skill.binding_unverified': true } }]), undefined);
  assert.equal(await diagnose([leader, { ...auditor, attributes: { ...auditor.attributes,
    'openjiuwen.execution.subject.parent_id': 'other' } }, ...own, auditCall]), undefined);
  const main = { ...root, attributes: { ...root.attributes, [subject]: 'main' } };
  const modelCall = (owner: string) => ({ ...spans[1], attributes: { ...spans[1].attributes, [subject]: owner } });
  assert.equal(await diagnose([main, modelCall('other'), ...spans.slice(2), rootLoad]), undefined);
  assert.deepEqual(await diagnose([main, modelCall('main'), ...spans.slice(2), rootLoad]), baseline);
  const wrapper = { ...child, spanId: '8'.repeat(16), name: 'wrapper', attributes: { kind: 'chain', [subject]: 'B' } };
  const retry = { ...childLoad, parentSpanId: wrapper.spanId, attributes: { ...childLoad.attributes, [subject]: 'main' } };
  const conflict = { ...retry, attributes: { ...retry.attributes, 'skill.version': 3 } };
  const unrelated = { ...child, attributes: { ...child.attributes, [subject]: 'C' } };
  for (const members of [[], [unrelated]]) {
    const source = [main, ...spans.slice(1), wrapper, ...members];
    assert.equal(await diagnose([...source, rootLoad, conflict]), undefined);
    assert.deepEqual(await diagnose([...source, rootLoad, retry]), baseline);
    assert.deepEqual(await diagnose([...source, retry]), baseline);
    assert.equal(await diagnose([main, { ...spans[1], parentSpanId: wrapper.spanId }, ...spans.slice(2),
      wrapper, retry, ...members]), undefined);
  }
  const other = { ...rootLoad, attributes: { ...rootLoad.attributes, [subject]: 'other' } };
  assert.equal(await diagnose([main, ...spans.slice(1), other]), undefined);
  assert.equal(await diagnose([main, ...spans.slice(1), child, other]), undefined);
  assert.deepEqual(await diagnose([main, ...spans.slice(1), child, rootLoad]), baseline);
  assert.equal(await diagnose([main, ...spans.slice(1), { ...rootLoad, parentSpanId: '9'.repeat(16) }]), undefined);
  assert.equal(await diagnose([root, ...spans.slice(1), child, childLoad]), undefined);
  for (const operation of ['create_agent', 'invoke_agent', 'execute_agent']) {
    const agent = { ...child, attributes: { 'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': operation,
      ...(operation === 'invoke_agent' && { kind: 'chain' }) } };
    const team = [root, ...spans.slice(1), agent, childLoad];
    for (const project of [coreBundle, spanBundle]) {
      const member = project(traceId, team).executions.find(row => row.execution.taskId === child.spanId);
      assert.ok(member?.session.interactions.some(row => row.spanId === childLoad.spanId), operation);
    }
    assert.equal(await diagnose(team), undefined, operation);
  }
  const internal = { ...child, attributes: { 'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': 'invoke_agent',
    'openjiuwen.execution.subject.kind': 'main_agent' } };
  assert.deepEqual(await diagnose([root, ...spans.slice(1), internal, childLoad]), baseline);
  assert.equal(await diagnose([root, ...spans.slice(1), childLoad]), undefined);
  assert.equal(await diagnose([root, spans[1], { ...spans[2], parentSpanId: child.spanId }, spans[3], child, rootLoad]), undefined);
  assert.deepEqual(await diagnose([root, ...spans.slice(1), child, rootLoad, load('6', child.spanId, 'pptx', true)]), baseline);
  const parent = { ...root, spanId: '9'.repeat(16), attributes: { kind: 'agent' } };
  assert.deepEqual(await diagnose([parent, { ...root, parentSpanId: parent.spanId }, ...spans.slice(1), rootLoad],
    undefined, root.spanId), baseline);
  assert.deepEqual(await diagnose(spans), { name: 'exporter', version: 2, digest: spans[0].attributes['skill.digest'] });
});

test('default diagnosis checks Jiuwen version ownership independently of finding anchors', async t => {
  const subject = 'openjiuwen.execution.subject.id';
  const main = { ...root, attributes: { ...root.attributes, [subject]: 'main' } };
  const wrapper = { ...spans[1], spanId: '8'.repeat(16), attributes: { kind: 'chain', [subject]: 'B' } };
  const first = load('7', main.spanId, 'xlsx', true);
  const nested = load('6', wrapper.spanId, 'xlsx', true);
  const retry = { ...nested, attributes: { ...nested.attributes, [subject]: 'main' } };
  const conflict = { ...retry, attributes: { ...retry.attributes, 'skill.version': 3, 'skill.digest': 'sha256:' + 'b'.repeat(64) } };
  async function check(allowed: boolean, ...extra: ObservationSpan[]) {
    const result = await diagnoseRun([main, ...spans.slice(1), ...extra]);
    assert.deepEqual(result.skills, allowed ? [baseline] : []);
    assert.deepEqual(result.findings[0].skill, allowed ? baseline : undefined);
    const run = { id: 'run', state: 'completed' as const, findings: result.findings, skills: result.skills };
    assert.equal(diagnosisRunCapabilities(run).skillOptimization.available, allowed);
  }
  await t.test('an undeclared load cannot inherit ownership through a foreign wrapper', async () => {
    await check(false, wrapper, nested);
    await check(true, wrapper, retry);
    await check(false, wrapper, { ...nested, attributes: { ...nested.attributes, [subject]: 'B' } });
    await check(true, { ...wrapper, attributes: { ...wrapper.attributes, [subject]: 'main' } }, nested);
  });
  await t.test('a declared conflict blocks optimization before and after its parent arrives', async () => {
    await check(false, first, conflict);
    await check(false, first, conflict, { ...wrapper, attributes: { ...wrapper.attributes, [subject]: 'main' } });
    await check(true, first, { ...conflict, attributes: { ...conflict.attributes, [subject]: 'B' } });
    await check(true, first, retry);
  });
  await t.test('a foreign Skill cannot hide a nested conflict', async () => {
    const foreign = load('8', main.spanId, 'pptx', true);
    await check(false, first, { ...foreign, attributes: { ...foreign.attributes, [subject]: 'B' } }, conflict);
    await check(true, first, { ...wrapper, attributes: { kind: 'agent', 'service.name': 'opencode' } }, conflict);
  });
});

test('default diagnosis allows a matching retry but rejects another Skill or an unverified load', async () => {
  const loaded = load('6', root.spanId, 'xlsx', true);
  const failed = load('2', root.spanId, 'pptx', false, false);
  const replay = (first: ObservationSpan, quote = 'not found') => diagnose([root, first, ...spans.slice(2), loaded], quote);
  const unresolved = { ...failed, attributes: { 'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': 'skill_tool', 'gen_ai.tool.call.arguments': '{}',
    'gen_ai.tool.call.result': '{"success":false,"error":"pptx not found"}' } };
  assert.equal(await replay(unresolved), undefined);
  assert.equal(await diagnose([spans[0], unresolved, ...spans.slice(2)], 'not found'), undefined);
  assert.equal(await replay({ ...unresolved, attributes: { ...unresolved.attributes,
    'gen_ai.tool.call.arguments': '{"skill_name":"pptx"}', 'skill.name': 'xlsx' } }), undefined);
  assert.deepEqual(await replay({ ...unresolved, attributes: { ...unresolved.attributes, 'gen_ai.tool.name': 'read_file' } }), baseline);
  assert.deepEqual(await replay({ ...unresolved, attributes: { ...unresolved.attributes, 'service.name': 'other-runtime' } }), baseline);
  assert.equal(await replay(failed), undefined);
  assert.equal(await replay(load('2', root.spanId, 'pptx', true, false), 'pptx'), undefined);
  assert.equal(await replay(load('2', root.spanId, 'pptx', true), 'pptx'), undefined);
  assert.equal(await replay(load('2', root.spanId, 'xlsx', true, false), 'xlsx'), undefined);
  const same = load('2', root.spanId, 'xlsx', true);
  assert.deepEqual(await replay(same, 'xlsx'), baseline);
  assert.equal(await replay({ ...same, attributes: { ...same.attributes,
    'agent_insight.skill.content_sha256': 'b'.repeat(64) } }, 'xlsx'), undefined);
  const explicit = (call: ObservationSpan, hash?: string, version: string | number = baseline.version) => {
    const { 'skill.digest': _digest, ...attributes } = call.attributes;
    return { ...call, attributes: { ...attributes, 'skill.version': version, ...(hash && { 'agent_insight.skill.content_sha256': hash }) } };
  };
  const full = explicit(same, 'c'.repeat(64), '1');
  const automatic = { ...loaded, attributes: { ...loaded.attributes, 'skill.version': 1 } };
  const mixed = (first: ObservationSpan, second: ObservationSpan) =>
    diagnose([root, first, ...spans.slice(2), second], 'xlsx', undefined, () => baseline.digest);
  for (const second of [explicit(loaded, undefined, 'v1'), automatic]) {
    assert.deepEqual(await mixed(full, second), { ...baseline, version: 1 });
    assert.equal(await mixed(explicit(same, 'd'.repeat(64), '1'), second), undefined);
  }
  const conflict = { ...automatic, attributes: { ...automatic.attributes, 'skill.digest': 'sha256:' + 'b'.repeat(64) } };
  assert.equal(await mixed(full, conflict), undefined);
  const truncated = explicit({ ...same, attributes: { ...same.attributes,
    'gen_ai.tool.call.result': '{"success":true,"truncated":true}' } }, undefined, '1');
  assert.deepEqual(await mixed(truncated, automatic), { ...baseline, version: 1 });
  assert.deepEqual(await mixed({ ...same, attributes: automatic.attributes }, { ...loaded, attributes: truncated.attributes }),
    { ...baseline, version: 1 });
  assert.equal(await mixed(truncated, conflict), undefined);
  for (const valid of [true, false]) {
    const first = explicit(same, (valid ? 'c' : 'd').repeat(64));
    const finding = await mixed(first, explicit(loaded));
    assert.deepEqual(finding, valid ? baseline : undefined);
  }
  const retry = load('2', root.spanId, 'xlsx', false, false);
  assert.deepEqual(await replay(retry), baseline);
  assert.equal(await replay({ ...retry, attributes: { ...retry.attributes, 'skill.version': 1 } }), undefined);
  assert.equal(await replay({ ...retry, attributes: { ...retry.attributes, 'agent_insight.skill.binding_unverified': true } }), undefined);
});

test('diagnosis commands reject CLI abbreviations, inline output paths and alternate library roots',()=>{
  assert.equal(validDiagnosisCommand('trajectory.js',['trajectory.json','node','--index','2']),true);
  assert.equal(validDiagnosisCommand('fault_modes.js',['show','plan.req_omission','--json']),true);
  for (const [script,args] of [
    ['trajectory.js',['trajectory.json','nodes','--out=/private/tmp/escape']],
    ['trajectory.js',['trajectory.json','nodes','--o','scripts/trajectory.js']],
    ['fault_modes.js',['--fm-dir=/private','list']],
    ['fault_modes.js',['--fm-dir','/private','list']],
    ['verify_output.js',['--trajectory','trajectory.json','--output=/private/secret']],
    ['verify_output.js',['--trajectory','trajectory.json','--output','output.json','--fm','references']],
  ] as [string,string[]][]) assert.equal(validDiagnosisCommand(script,args),false,JSON.stringify(args));
});

test('early-exclusion feedback identifies byte-for-byte reason mismatch without rewriting model evidence', async () => {
  const {diagnosisDraftProblem}=await import('../../../../extensions/diagnosis/analyzers/diagnosis');
  const candidate={level:'初筛排除',confirmed:false,reason:'Observed recovery.',disposition:{status:'excluded',reason:'A paraphrase.'}};
  assert.match(diagnosisDraftProblem(JSON.stringify([candidate]))!,/byte for byte/);
  candidate.disposition.reason=candidate.reason;
  assert.equal(diagnosisDraftProblem(JSON.stringify([candidate])),undefined);
  assert.match(diagnosisDraftProblem('{"candidates":[]}')!,/JSON array/);
  assert.match(diagnosisDraftProblem('[{"id":"C1","fm_type":"exec.logic_error","level":"high"}]','candidates.json')!,/Required fields/);
  assert.equal(diagnosisDraftProblem('[{"candidate_id":"0:exec.logic_error","step_index":0,"fm_id":"exec.logic_error","level":"高","note":"Original evidence."}]','candidates.json'),undefined);
});


test('native tool reasoning remains in the frozen source and JavaScript diagnosis trajectory', async () => {
  const observed=[spans[0],{...spans[1],attributes:{kind:'tool','gen_ai.tool.name':'read','gen_ai.reasoning':'Check all rows before filtering.','gen_ai.tool.call.arguments':{path:'rows.csv'},output:'Three rows read.'}},spans[2],spans[3]];
  const source=spanBundle(traceId,observed);
  assert.equal(source.executions[0].session.interactions[1].reasoning_content,'Check all rows before filtering.');
  const {analyzer:a}=analyzer('empty');
  const result=await a.analyze(context,{traceId,spans:observed,anchors:[]});
  assert.equal(result.artifacts.trajectory?.events[1].belief,'Check all rows before filtering.');
  assert.match(result.artifacts.trajectory?.events[1].output ?? '',/Three rows read/);
});

test('documented read-only library validation and prepared node outputs use the same command contract',()=>{
 assert.equal(validDiagnosisCommand('validate_fault_modes.js',[]),true);
 assert.equal(validDiagnosisCommand('trajectory.js',['trajectory.json','nodes','--level','2','--mode','summary','--out','nodes_L2.json']),true);
 assert.equal(validDiagnosisCommand('trajectory.js',['trajectory.json','nodes','--out','scripts/trajectory.js']),false);
 assert.equal(validDiagnosisCommand('validate_fault_modes.js',['--fm-dir','/private']),false);
});

test('native tool affordances expose the file contract and publish through original stage validation',async()=>{
 const phases:string[]=[];
 const a=createTraceDiagnosisAnalyzer({logger,instanceId:'native-contract',runtime:{key:'alternate-native-runtime',version:'fixture',capabilities: () => ({ workspace: false, toolProtocol: 'native', maximumTimeoutMs: 3600000 }),
  async run(ctx,input){
   const tools=new Map(input.tools!.map(tool=>[tool.name,tool]));
   const call=(name:string,args:Record<string,unknown>,readOnly=false)=>tools.get(name)!.invoke(ctx,args,{readOnly});
   const list=await call('list',{});assert.ok(JSON.stringify(list.output).includes('workflows/sop-scan.md'));
   const missing=await call('read',{path:'workflows/sop-verify.md'});assert.equal((missing.output as {exists:boolean}).exists,false);
   const stats=await call('javascript',{script:'trajectory.js',args:['stats']});assert.ok(stats.output);
   await assert.rejects(call('javascript',{script:'diagnosis_stage.js',args:['scan','--help']},true));
   await assert.rejects(call('javascript',{script:'trajectory.js',args:['nodes','--out','nodes_L2.json']},true));
   await assert.rejects(call('publish',{phase:'scan'},true));
   await call('write',{path:'candidates.json',content:'[]'});
   assert.equal((await call('publish',{phase:'scan'})).completed,true);
   return {text:'Verified.',artifacts:[]};
  }}});
 const result=await a.analyze(context,{traceId,spans,anchors:[],publish:async phase=>{phases.push(phase);}});
 assert.equal(result.artifacts.validation?.passed,true);assert.deepEqual(phases,['prepare','profile','scan','verify']);
});

test('the host validates reviewed artifacts when a native agent ends without an explicit verification tool',async()=>{
 for(const mode of ['finding','invalid-quote'] as const){
 const model=protocolModel(mode);
 const a=createTraceDiagnosisAnalyzer({logger,instanceId:'host-finalization',runtime:{key:'native-fixture',version:'1',capabilities: () => ({ workspace: false, toolProtocol: 'native', maximumTimeoutMs: 3600000 }),
  async run(ctx,input){
   assert.equal(input.requireToolCompletion,false);
   const runtime=createToolAgentRuntime({logger,instanceId:'host-finalization',complete:model.complete});
   const tools=input.tools!.map(tool=>tool.name!=='javascript'?tool:{...tool,
    async invoke(context:typeof ctx,action:Readonly<Record<string,unknown>>,scope:{readOnly:boolean}){
     if(action.script==='diagnosis_stage.js'&&Array.isArray(action.args)&&action.args[0]==='verify')return {completed:true,output:'Agent finished after review'};
     if(action.script==='diagnosis_stage.js'&&Array.isArray(action.args))return input.tools!.find(tool=>tool.name==='publish')!.invoke(context,{phase:action.args[0]},scope);
     return tool.invoke(context,action,scope);
    }});
   return runtime.run(ctx,{...input,agentKey:runtime.key,tools});
  }}});
 if(mode==='invalid-quote')await assert.rejects(a.analyze(context,{traceId,spans,anchors:[]}),
  error=>error instanceof ApplicationError&&error.definition.code==='TRACE_DIAGNOSIS_VALIDATION_FAILED');
 else {const result=await a.analyze(context,{traceId,spans,anchors:[]});
  assert.equal(result.artifacts.validation?.passed,true);assert.equal(result.artifacts.output?.[0].fm_list[0].fm_type,'plan.req_omission');}
 }
});

test('team review retains manual grades, validates check evidence and avoids guessing a Skill from an F1 loss', async () => {
  const plugin = createTeamEvidencePlugin({ identify: () => ({ traceId }) });
  const call = { ...spans[2], attributes: { ...spans[2].attributes, 'skill.name': 'audit',
    'openjiuwen.execution.subject.id': 'auditor', 'tool.status': 'completed' } };
  const point = (skill: string) => ({ label: skill, score: 100, evidence: { json: {
    check: { skill }, traceId, spanId: call.spanId, subjectId: 'auditor' } } });
  const linked = (revision: string) => ({ label: 'member', score: 100, evidence: { json: {
    ...point('audit').evidence.json, rootTraceId: traceId, traceId: 'linked', teamRevision: 'team', traceRevision: revision } } });
  const snapshot = { traceId, traceRevision: 'root', experimentId: 'e', caseId: 'c', input: 'task', inputHash: 'hash',
    actualOutput: 'bad', referenceOutput: null, interactionCount: 1, results: [
      { id: 'a', evaluator: 'preset-team-valid-ids', version: '1.0.0', score: 0, evidence: { formatViolation: true } },
      { id: 'b', evaluator: 'preset-team-checks', version: '1.0.0', score: 100, evidence: { points: [point('audit'), point('other'), linked('child'), linked('stale')] } },
      { id: 'c', evaluator: 'preset-team-checks', version: '1.0.0', score: 0, humanScore: 100, humanReason: 'verified' },
    ] };
  const review = (id: string) => plugin.analyze(context, { protocolVersion: 1, executionId: traceId, options: {},
    contexts: [caseDiagnosisContext({ ...snapshot, traceId: id })],
    evidence: [{ traceId, artifact: { id: 'trace', revision: '1', digest: baseline.digest } }] }, {
    async readEvidence() { return { format: 'agent-insight.trace-bundle', version: 2, traceId,
      team: { revision: 'team', traceRevision: 'root', incomplete: false,
        members: [{ traceId: 'linked', revision: 'child', spans: [{ ...call, traceId: 'linked' }] }] },
      spans: [spans[0], spans[1], call, ...spans.slice(3)] }; },
    async publish() {},
  });
  const result = await review(traceId);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].skill, undefined);
  const table = result.report.sections[0];
  assert.ok(table.type === 'table');
  assert.deepEqual(table.rows.map(r => r[2]), ['INVALID_DELIVERY', 'PASS', 'MISSING_EVIDENCE', 'PASS', 'MISSING_EVIDENCE', 'MANUAL_REVIEW']);
  assert.equal(table.rows[5][1], 100);
  assert.match(String(table.rows[3][3]), /linked/);
  await assert.rejects(review('other'), (e: unknown) => e instanceof ApplicationError && e.definition.code === 'TRACE_DIAGNOSIS_INPUT_INVALID');
});

test('Jiuwen team history distinguishes missing evidence from empty output and keeps the final answer out of model counts', () => {
  const root = { ...spans[0], parentSpanId: undefined, attributes: { kind: 'agent', input: 'prompt', output: 'answer',
    'gen_ai.agent.name': 'team-leader', 'openjiuwen.execution.subject.kind': 'team_leader',
    'evaluation.team.evidence': 'team.history.get' } };
  const tool = { ...root, spanId: 'tool', parentSpanId: root.spanId, attributes: { kind: 'tool', 'tool.status': 'completed' } };
  for (const convert of [coreBundle, spanBundle]) {
    const [node] = convert(traceId, [root, tool, { ...tool, spanId: 'empty', attributes: { ...tool.attributes, output: '' } }]).executions;
    assert.equal(node.execution.llmCallCount, 0);
    assert.equal(node.execution.coverage, 'history');
    const outputs = node.session.interactions.flatMap(row => (row.tool_calls ?? []) as { output?: string }[]);
    assert.equal(outputs.find(c => (c as any).id === 'tool')?.output, undefined);
    assert.equal(outputs.find(c => (c as any).id === 'empty')?.output, '');
  }
});

test('team rule evidence requires the correct owner, a verified executed clause and a complete frozen revision', async () => {
  const { reviewTeamSkills } = await import('../../../../extensions/diagnosis/analyzers/diagnosis/team-skills');
  const subject = 'openjiuwen.execution.subject.id';
  const a = { [subject]: 'leader', 'openjiuwen.execution.subject.kind': 'team_leader' };
  const actor = { ...spans[0], endTimeUnixNano: '1700000005000000000', parentSpanId: undefined,
    attributes: { ...a, 'gen_ai.operation.name': 'invoke_agent', 'agent_insight.team.coverage': 'native' } };
  const call = load('2', actor.spanId, 'flow', true, false);
  const loader = { ...call, attributes: { ...call.attributes, ...a, 'evaluation.team.evidence': 'team.history.get',
    'agent_insight.native.span_id': call.spanId, 'agent_insight.native.trace_id': 'trace',
    'gen_ai.tool.call.result': JSON.stringify({ success: true, data: { skill_content: 'original rule' } }) } };
  const check = async (rule: string, incomplete = false, holder = 'leader', same = true, asset?: string, executionSpanId = actor.spanId) => {
    const point = { score: 0, label: 'merge', evidence: { json: {
      subjectId: holder, executionSpanId, spanId: actor.spanId, traceId, rootTraceId: traceId, teamRevision: 'team', traceRevision: 'r',
      check: { tool: 'delivery', rule, validIds: { mergeFrom: [1], exclude: ['1'] } }, actual: ['1'], expected: [] } } };
    const findings = [];
    const root = asset ? { ...actor, attributes: { ...actor.attributes,
      'evaluation.team.source': 'swarm_skill', 'evaluation.team.asset': asset } } : actor;
    const preview = { ...loader, spanId: 'preview', attributes: { ...loader.attributes, 'skill.name': 'dependency',
      'agent_insight.native.span_id': 'dep', 'gen_ai.tool.call.arguments': '{"skill_name":"dependency"}' } };
    const rows = await reviewTeamSkills({ context, spans: [root, loader, ...(asset !== undefined ? [preview] : [])], skills: [], findings,
      team: { revision: 'team', traceRevision: 'r', incomplete, members: [] },
      evidence: [{ traceId, artifact: { id: 'trace', revision: '1', digest: baseline.digest } }],
      snapshot: { experimentId: 'e', caseId: 'c', input: '', actualOutput: '', referenceOutput: null, inputHash: 'h',
        traceRevision: 'r', traceId, interactionCount: 1, results: [{ id: 'i', evaluator: 'preset-team-checks',
          score: 0, version: '1.0.0', evidence: { points: [point] } }] },
      resolve: async (_, name, time, files) => same && files.get('SKILL.md') === 'original rule' ? { ...baseline, name } : undefined });
    return { rows, findings };
  };
  const verified = await check('original rule');
  assert.equal(verified.findings[0]?.skill?.name, 'flow');
  assert.equal(verified.rows[0].checks[0].finding, 0);
  const inspected = await check('original rule', false, 'leader', true, 'flow');
  assert.deepEqual(inspected.rows.map(row => row.name), ['flow']);
  assert.deepEqual(inspected.findings.map(f => f.skill?.name), ['flow']);
  assert.deepEqual((await check('original rule', false, 'leader', true, 'other')).findings, []);
  assert.deepEqual((await check('original rule', false, 'leader', true, '')).findings, []);
  assert.deepEqual((await check('wrong rule')).findings, []);
  assert.deepEqual((await check('original rule', false, 'leader', true, 'flow', 'other')).findings, []);
  assert.deepEqual((await check('original rule', true)).findings, []);
  assert.deepEqual((await check('original rule', false, 'member')).findings, []);
  assert.deepEqual((await check('original rule', false, 'leader', false)).findings, []);
});

test('one cluster fault links only explicitly cited, pinned executions and keeps rule indexes on replay', async () => {
  const plugin = adaptTraceDiagnosisAnalyzer(analyzer('empty').analyzer, () => ({ traceId }));
  const row = (name: string, agent: string, leader = false) => ({
    name, agent, leader, traceId, executionSpanId: agent, subjectId: 'id-' + agent, spanId: 'load-' + agent,
    baseline: { name, version: 1, digest: 'sha256:' + 'a'.repeat(64) }, checks: [],
  });
  const leader = row('s802-dispatch', 'team-leader', true);
  const auditor = row('s802-check', 'auditor');
  const collector = row('s802-pick', 'collector');
  const evidence = [{ traceId, artifact: { id: 'trace', revision: '1', digest: leader.baseline.digest } }];
  const actions = [
    '修改团队技能 s802-dispatch 的汇总规则', '修复 s802-check 的筛选', 'Verify s802-dispatch.',
    '修改 s802-pick', '修改 s802-check-extended', '同时修改 s802-check 和 s802-dispatch',
  ].map(action => ({ dimension: 'skill', action })).concat({ dimension: 'harness', action: '检查 s802-dispatch' });
  const output = [{ step_index: 38, fm_list: [{ name: 'Invalid orders', level: '高', fm_type: 'custom.skill_rule_error',
    development: { root_cause: { step_index: 4, event_id: '4', note: 'bad rule' }, manifestation: { event_id: '38' } },
    evidence: [{ event_id: '29', quote: 'incorrect filter' }], fix: { actions, verification: 'test both' },
  }] }];
  const original = { code: '38:custom.skill_rule_error', explanation: 'Invalid orders', evidence, correctionGuidance: 'fix rules' };
  const rule = { code: 'TEAM_RULE_2', explanation: 'rule', evidence, skill: collector.baseline };
  const stored = {
    summary: '1 fault', findings: [original, rule],
    report: { ...plugin.descriptor.report, sections: [], payload: { teamSkills: [leader, auditor, collector] } },
  };
  const replay = async (teamSkills = stored.report.payload.teamSkills, prefix = '', bound = false) => {
    const event = (step: number, member: typeof leader, key: string) => ({
      event_id: String(step), step_index: step,
      meta: { source_refs: [{ executionId: traceId + ':' + key + member.executionSpanId, spanId: key + member.spanId }] },
    });
    const trajectory = { events: [event(4, leader, ''), event(29, auditor, prefix)] };
    const result = await plugin.restoreLinks!({ ...stored, report: { ...stored.report, payload: { teamSkills } },
      findings: bound ? [{ ...original, skill: leader.baseline }, rule] : stored.findings },
      async key => key === 'output' ? output : trajectory);
    assert.ok(result);
    assert.deepEqual(result.findings.slice(0, 2), stored.findings);
    return result;
  };
  const result = await replay();
  assert.deepEqual(result.report.payload?.teamActions, [
    { source: 0, finding: 2, actions: [0, 2] }, { source: 0, finding: 3, actions: [1] },
  ]);
  assert.deepEqual(result.findings.slice(2).map(f => [f.skill?.name, f.correctionGuidance]), [
    [leader.name, actions[0].action + '\n' + actions[2].action], [auditor.name, actions[1].action],
  ]);
  assert.equal(stored.findings.length, 2);
  assert.equal(await plugin.restoreLinks!(result, async () => assert.fail('already published')), undefined);
  const linked = { ...auditor, traceId: 'child' };
  assert.equal((await replay([leader, linked], 'child:')).findings.length, 4);
  assert.equal((await replay([leader, linked], '', true)).findings.length, 3, 'no cross-trace span collision');
  for (const other of [
    [{ ...auditor, spanId: 'other' }], [{ ...auditor, executionSpanId: 'other' }],
    [{ ...auditor, baseline: { ...auditor.baseline, digest: '' } }],
    [auditor, { ...auditor, executionSpanId: 'second', name: 'other-skill' }],
    [auditor, { ...auditor, traceId: 'other', name: 'other-skill' }],
  ]) {
    const partial = await replay([leader, ...other]);
    assert.deepEqual(partial.findings.slice(2).map(f => f.skill?.name), [leader.name]);
  }
});

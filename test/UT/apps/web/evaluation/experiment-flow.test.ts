import assert from 'node:assert/strict';
import test from 'node:test';
import { executionLimits, sourceAgent, evaluationGroup, mapCaseFields, confirmationRows, assetFields, importRows, triggerDatasetName } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-flow';

test('runtime reliability, tools, safety and custom evaluators are not duplicated across categories', () => {
  assert.equal(evaluationGroup('preset-agent-tool-success-rate'), 'reliability');
  assert.equal(evaluationGroup('preset-ras-reliability-detection-recovery'), 'reliability');
  assert.equal(evaluationGroup('preset-agent-tool-selection'), 'process');
  assert.equal(evaluationGroup('skill-trigger-analyzer'), 'process');
  assert.equal(evaluationGroup('preset-content-gender-discrimination'), 'safety');
  assert.equal(evaluationGroup('preset-text-exact-match'), 'outcome');
  assert.equal(evaluationGroup('preset-fluency-text'), 'quality');
  assert.equal(evaluationGroup('custom-1'), 'custom');
});

test('dataset import maps source fields once, preserving context, answers, IDs and turns', () => {
  const rows = [{id: 'A100', query:'包裹呢？', context:'已交接', ground_truth:'发货', answer:'未发货'},
    {id:'A101', query:'什么时候到？', turns:['在哪','什么时候到？'], label:'收到'}];
  const fields = assetFields(rows);
  assert.equal(fields.input, 'query');
  assert.equal(fields.expectedOutput, 'ground_truth');
  const [single, multi] = mapCaseFields(rows, fields);
  assert.equal(single.values.context, '已交接');
  assert.equal(single.values.output, '未发货');
  assert.equal(single.id,'A100');
  assert.equal(single.expectedOutput,'发货');
  assert.deepEqual(multi.values.turns, [{input:'在哪'},{input:'什么时候到？'}]);
  assert.equal(multi.expectedOutput, '');
  assert.throws(() => mapCaseFields(rows, { input: 'query', expectedOutput: 'query' }), /duplicate/);
  assert.throws(() => mapCaseFields(rows, { input: 'context' }), /2/);
  assert.throws(() => mapCaseFields([{input:'',output:'x'}], { input:'input' }), /1/);
});

test('final review shows the selected items and the reference override used for scoring', () => {
  const rows = confirmationRows([{id:'C2',input:'a',expectedOutput:'no'}, {id:'C3',input:'b',expectedOutput:'yes'}],
    new Map([['C2',{traceId:'T2',referenceOutput:'yes'}]]));
  assert.equal(rows[0].reference, 'yes');
  assert.equal(rows[0].id,'T2');
  assert.equal(rows[1].id, 'C3');
});

test('CSV file column names survive until explicitly mapped and invalid rows are not skipped', () => {
  const cases = importRows('id,query,output,ground_truth\nabc,"a,b",out,expected', 'sample.csv');
  assert.equal(cases[0].query, 'a,b');
  const [case1] = mapCaseFields(cases,assetFields(cases));
  assert.equal(case1.expectedOutput,'expected');
  assert.equal(case1.values.output,'out');
  assert.throws(()=>importRows('a,b\n1', 'bad.csv'));
});

test('copy restores a server Agent even without a list summary and never treats trigger routing as an Agent', () => {
  const plan = { mode:'execute_then_score' as const, executionTarget:'opencode',
    dataset:{id:'orders',revision:'1',digest:'d'}, evaluators:[] };
  assert.deepEqual(sourceAgent({plan}), { name:'opencode', harness:'opencode' });
  assert.deepEqual(sourceAgent({plan:{...plan,executionTarget:'model-trigger'}, skill:{ name:'orders',version:1,preset:'trigger' }}), {name:''});
  assert.equal(sourceAgent({plan:{mode:'score_only',evaluators:[],evidence:[]}}).name,'');
});

test('keeps custom case identifiers during import and allows explicitly generating new identifiers', () => {
  const records = importRows('case_id,question\nA102,Where?\nA101,When?', 'cases.csv');
  const first = triggerDatasetName('order-routing', new Date(2026, 11, 21, 9, 5, 0));
  assert.equal(first, 'order-routing · 2026-12-21 09:05:00');
  assert.notEqual(first, triggerDatasetName('order-routing', new Date(2026, 11, 21, 9, 5, 1)));
  assert.equal(triggerDatasetName('x'.repeat(100), new Date()).length, 50);
  assert.match(triggerDatasetName('order-routing', new Date(), 2), / · v2 · /);
  assert.equal(triggerDatasetName('x'.repeat(100), new Date(), 123).length, 50);
  const mapping = assetFields(records);
  assert.equal(mapping.id, 'case_id');
  assert.deepEqual(mapCaseFields(records, mapping).map(c => c.id), ['A102', 'A101']);
  assert.deepEqual(mapCaseFields(records, { ...mapping, id: '' }).map(c => c.id), ['case-1', 'case-2']);
  assert.throws(() => mapCaseFields([records[0], records[0]], mapping), /2/);
});

test('a Skill-capable device has the same timeout default in both modes, with distinct execution limits', () => {
  const ordinary = { defaultTimeoutSeconds:600, minTimeoutSeconds:30, maxTimeoutSeconds:3600,
    defaultConcurrency:3, maxConcurrency:100 };
  const current = executionLimits(ordinary, { supportsSkillSnapshot:true, active:false });
  assert.deepEqual(current, { ...ordinary, defaultTimeoutSeconds:300 });
  const pinned = executionLimits(ordinary, { supportsSkillSnapshot:true, active:true });
  assert.deepEqual(pinned, { defaultTimeoutSeconds:current.defaultTimeoutSeconds, minTimeoutSeconds:30,
    maxTimeoutSeconds:300, defaultConcurrency:1, maxConcurrency:1 });
  assert.equal(executionLimits(ordinary, { active:false }), ordinary);
  assert.equal(executionLimits(ordinary, { active:true, supportsSkillSnapshot:false }), ordinary);
  assert.deepEqual(executionLimits(ordinary, { active:true }), pinned);
  assert.equal(executionLimits(ordinary, { active:true, trigger:true }).defaultTimeoutSeconds, 120);
  for (const active of [false, true]) {
    const skill = { supportsSkillSnapshot:true, active };
    assert.equal(executionLimits({ ...ordinary, defaultTimeoutSeconds:90 }, skill).defaultTimeoutSeconds, 90);
    assert.equal(executionLimits({ ...ordinary, maxTimeoutSeconds:60 }, skill).defaultTimeoutSeconds, 60);
  }
});

test('copying a watch keeps its own scope, not a source inferred from earlier traces', () => {
  const base = {mode: 'score_only' as const, evaluators: [], evidence: []};
  assert.deepEqual(sourceAgent({plan:{ ...base, watch:{ allAgents: true }},
    listSummary:{agentName:'build',caseCount:1,overallScore:null,partial:false}}), {name:''});
  assert.deepEqual(sourceAgent({plan:{ ...base, watch:{agentName:'build', agentHarness:'opencode'}}}),
    {name:'build', harness:'opencode'});
});

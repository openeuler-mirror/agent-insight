import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRunTraceNodes, createTraceTreeLookup, type TraceNodeItem } from '../../../../../apps/web/src/lib/modules/diagnosis/trace-tree';
import { buildTracePortrait, readTraceSource } from '../../../../../apps/web/src/lib/modules/diagnosis/trace-portrait';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import { latestRunsByTrace, type RunSummary } from '../../../../../apps/web/src/lib/modules/diagnosis/presentation';

test('the diagnosis list keeps independent artifact reports without a Trace and the latest report per Trace', () => {
  const run = (runId: string, executionId: string, createdAt: string): RunSummary => ({
    runId, executionId, createdAt, status: 'done', title: runId, targeted: false, findingCount: 1, modes: [],
  });
  const visible = latestRunsByTrace([run('old', 't', '01'), run('new', 't', '02'), run('trigger', '', '03'), run('files', '', '04')]);
  assert.deepEqual(visible.map(item => item.runId), ['files', 'trigger', 'new']);
});

test('frozen child-agent evidence resolves by native span before a repeated local interaction index', () => {
  const root: TraceNodeItem = {id:'root', name:'Root', meta:'', status:'ok', step:1, kind:'llm', interactionIndex:0};
  const child: TraceNodeItem = {id:'child', name:'Child', meta:'', status:'ok', step:2, kind:'llm', interactionIndex:1};
  const lookup = createTraceTreeLookup([root,child], {
    executionId:'execution-root', sourceExecutionIds:['execution-root','execution-child'],
    source:{timestamp:'2026-12-07T00:00:00Z'}, interactions:[
      {role:'assistant',content:'Root decision',spanId:'span-root'},
      {role:'assistant',content:'Child decision',spanId:'span-child'},
    ],
  });
  const event = {step_index:1,event_id:'event-child',agent_name:'child',input:'',belief:'',output:'',error:'',
    meta:{source_refs:[{executionId:'execution-child',interactionIndex:0,spanId:'span-child'}]}};
  assert.equal(lookup(event,'llm'),child);
  assert.equal(lookup({...event,meta:{source_refs:[{executionId:'unrelated',spanId:'span-child'}]}},'llm'),undefined);
});

test('original portrait step labels interpolate through the platform translator in both languages', () => {
  assert.equal(createTranslator('zh')('diagnosis.workbench.e0edf78d19',{value0:7}),'步骤 7');
  assert.equal(createTranslator('en')('diagnosis.workbench.e0edf78d19',{value0:7}),'Step 7');
});


test('portrait LLM details retain recorded reasoning when visible output contains only a tool call', () => {
  const nodes=buildRunTraceNodes({executionId:'execution',source:{timestamp:'2026-12-07T00:00:00Z'},
    interactions:[{role:'assistant',content:'',reasoning_content:'Check the misspelled account before filtering.',
      tool_calls:[{id:'call',type:'function',function:{name:'read',arguments:'{}'},state:'success',output:'Original row'}]}]},'zh');
  const llm=nodes.find(node=>node.kind==='llm');
  assert.match(llm?.rawOutput ?? '',/Check the misspelled account before filtering/);
  assert.match(llm?.rawOutput ?? '',/思考/);
  const explicit = buildRunTraceNodes({ executionId: 'execution', source: { timestamp: '2026-12-07T00:00:00Z' },
    interactions: [{ role: 'assistant', trace_kind: 'chat', content: '' },
      { role: 'assistant', trace_kind: 'execute_tool', content: '',
        tool_calls: [{ id: 'call', type: 'function', function: { name: 'read', arguments: '{}' }, state: 'success', output: 'row' }] },
      { role: 'assistant', trace_kind: 'llm', content: 'done' }] }, 'zh');
  assert.equal(explicit.filter(node => node.kind === 'llm').length, 2);
  assert.equal(explicit.filter(node => node.kind === 'tool').length, 1);
});


test('native span-only source references retain original user data without duplicating portrait counts or context', () => {
  const bundle=JSON.parse('{"format":"agent-insight.trace-bundle","version":1,"rootExecutionId":"execution","executions":[{"execution":{"id":"execution","timestamp":"2026-12-07T00:00:00Z"},"session":{"interactions":[{"spanId":"user-span","role":"user","content":"Keep the original requirement."}]}}]}');
  const event={step_index:0,event_id:'user-event',agent_name:'agent',event_type:'user_input',input:'Keep the original requirement.',belief:'',output:'',error:'',
    meta:{role:'user',source_refs:[{executionId:'execution',spanId:'user-span'}]}};
  assert.equal(readTraceSource(bundle.executions[0].session,event.meta.source_refs[0]).interaction?.content,'Keep the original requirement.');
  const portrait=buildTracePortrait(bundle,[event],null);
  assert.equal(portrait.userInteractions,1);
  assert.equal(portrait.context.filter(entry=>entry.kind==='user').length,0);
  assert.equal(readTraceSource(bundle.executions[0].session,{executionId:'execution',spanId:'missing'}).interaction,undefined);
});

test('Jiuwen team members keep their assistant, tool and Skill calls under the frozen parent', () => {
  const interactions = ['team-leader', 'auditor', 'collector'].flatMap((agent, i) => {
    const owner = { agent, teamRoot: 'team-leader', teamChild: !!i, subagent_session_id: i ? agent : undefined };
    return [{ ...owner, role: 'assistant', trace_kind: 'llm', content: 'answer' },
      { ...owner, role: 'assistant', trace_kind: 'tool', tool_calls: [{
        id: agent, function: { name: i ? 'skill_tool' : 'view_task', arguments: '{}' }, output: 'ok' }] }];
  });
  const nodes = buildRunTraceNodes({ executionId: 'run', source: { timestamp: '' }, interactions }, 'zh');
  assert.deepEqual(nodes.filter(n => n.kind === 'agent').map(n => n.depth), [0, 1, 1]);
  assert.deepEqual(nodes.filter(n => n.kind === 'llm').map(n => n.depth), [1, 2, 2]);
  assert.deepEqual(nodes.filter(n => n.kind === 'skill').map(n => n.depth), [2, 2]);
  assert.match(createTranslator('zh')('diagnosis.team.counts', { agents: 3, models: 21 }), /3 .*21/);
});

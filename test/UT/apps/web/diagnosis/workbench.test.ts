import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import strings from '../../../../../apps/web/src/lib/modules/diagnosis/ui-strings.json';
import { buildDiagnosisWorkbench } from '../../../../../apps/web/src/lib/modules/diagnosis/workbench-profiles';
import type { DiagnosisRun } from '../../../../../apps/web/src/lib/api/modules/diagnosis/diagnosis';
import type { Artifacts } from '../../../../../apps/web/src/lib/modules/diagnosis/presentation';
const t=createTranslator('zh');
const text={t,label(value:string){const key=(strings as Record<string,string>)[value];return key?t(key):value;}};
function generic(stageCount:number):DiagnosisRun {
 return {id:'diagnosis-run-generic',state:'completed',evidence:[],protocol:{version:1,binding:{descriptor:{protocolVersion:1,ref:{key:'different-workflow',version:'1'},digest:'a'.repeat(64),title:{zh:'不同方法',en:'Different method'},requiredEvidence:[],requiresModel:false,optionsSchema:{type:'object'},report:{type:'different-report',version:'3',renderer:'generic'}}},input:{options:{}},artifacts:{},
  stages:Array.from({length:stageCount},(_,i)=>({id:'stage-'+i,title:'Stage '+i,state:'completed',updatedAt:'2026-12-07T00:00:00Z'})),events:[],
  result:{summary:'A different result',findings:[{code:'CUSTOM_CHECK',explanation:'Custom conclusion',evidence:[]}],report:{type:'different-report',version:'3',renderer:'generic',sections:[{type:'table',title:'Custom details',columns:['Key'],rows:[['Own result']]},{type:'metrics',title:'Metrics',values:[{label:'Count',value:7}]}],payload:{entirelyDifferent:{items:[1,2]}}}}}};
}
const finding={fm_type:'exec.logic_error',name:'Omitted rows',level:'高',confidence:'高',silent:true,
 development:{manifestation:{event_id:'e2',step_index:2,note:'One requested row is missing'},direct_cause:{event_id:'e1',step_index:1,note:'Filtered only a page'},root_cause:{event_id:'e1',step_index:1,note:'Incomplete selection rule'}},
 evidence:[{event_id:'e1',quote:'Use first page',explanation:'The recorded decision'}],fix:{actions:[{dimension:'skill',action:'Read all pages'}],verification:'Expect three rows'}};
const artifacts:Artifacts={profile:{eventCount:3,l1Count:3,agents:{},tools:{}},trajectory:{goal:'Export all rows',events:[{step_index:1,event_id:'e1',agent_name:'agent',event_type:'llm',input:'',output:'Use first page',belief:'',error:''},{step_index:2,event_id:'e2',agent_name:'agent',event_type:'llm',input:'',output:'Two rows exported',belief:'',error:''}]},scan:[{step_index:2,fm_id:'exec.logic_error',level:'高',note:'Potential omission'}],output:[{step_index:2,fm_list:[finding]}]};
function legacy(state:'completed'|'failed'='completed'):DiagnosisRun {
 return {id:'trace-diagnosis-run-legacy',state,evidence:[],diagnosisDetails:{executionId:'trace',anchors:[],status:state==='completed'?'done':'failed',phase:'verify',artifacts:{},updatedAt:'2026-12-07T00:00:00Z'}};
}
test('PR711 data maps into shared trace, candidates and finding blocks without losing evidence or repair content',()=>{
 const snapshot=buildDiagnosisWorkbench(legacy(),{...artifacts},{},'/runs/legacy',text);
 assert.deepEqual(snapshot.stages.map(s=>[s.title,s.state]),[['轨迹画像','completed'],['异常分析','completed'],['根因诊断','completed']]);
 assert.deepEqual(snapshot.panels.map(p=>p.kind),['trace','candidates','findings']);
 const report=snapshot.panels.find(p=>p.kind==='findings');assert.ok(report?.kind==='findings');
 const item=report.report.findings[0];assert.equal(item.name,'Omitted rows');
 assert.deepEqual(item.sections.map(s=>s.block.kind),['breadcrumbs','timeline','fix']);
 const repair=item.sections[2].block;assert.ok(repair.kind==='fix');assert.equal(repair.actions?.[0].text,'Read all pages');assert.equal('verification' in repair,false);
 assert.equal(finding.fix.verification,'Expect three rows');
 const noActions={...finding,fix:{...finding.fix,actions:[]}};
 const withoutActions=buildDiagnosisWorkbench(legacy(),{...artifacts,output:[{step_index:2,fm_list:[noActions]}]},{},'/runs/legacy',text);
 const noRepairs=withoutActions.panels.find(p=>p.kind==='findings');assert.ok(noRepairs?.kind==='findings');
 assert.deepEqual(noRepairs.report.findings[0].sections.map(s=>s.block.kind),['breadcrumbs','timeline']);
 const evidence=item.more[0].block;assert.ok(evidence.kind==='evidence');assert.deepEqual(evidence.quotes,[{quote:'Use first page',explanation:'The recorded decision',step:1}]);
 assert.equal(item.skillGroup, undefined);

 // The presentation order is independent of the diagnostic indices, even with identical titles.
 const run = legacy();
 run.findings = ['orders', 'delivery', 'orders'].map((name, i) => ({
   code: '2:exec.logic_error', explanation: finding.name, evidence: [],
   skill: { name, version: i + 1, digest: 'digest-' + i },
 }));
 run.capabilities = { skillOptimization: { available: true, eligibleFindings: [0, 1] } };
 const fix = { ...finding.fix, actions: [...finding.fix.actions,
   { dimension: 'tool', action: 'Check count' }, { dimension: 'skill', action: 'Join results' }] };
 const output = [{ step_index: 2, fm_list: [{ ...finding, level: '低' }, { ...finding, fix }, { ...finding, level: '中' }] }];
 const sorted = buildDiagnosisWorkbench(run, { ...artifacts, output }, {}, '/runs/legacy', text).panels[2];
 assert.ok(sorted.kind === 'findings');
 assert.deepEqual(sorted.report.findings.map(f => [f.index, f.skillGroup?.name, f.skillGroup?.version]),
   [[1, 'delivery', 2], [2, undefined, undefined], [0, 'orders', 1]]);
 const multiple = sorted.report.findings[0].sections[2].block;
 assert.ok(multiple.kind === 'fix');
 assert.deepEqual(multiple.actions?.filter(action => action.dimension === 'skill').map(action => action.text), ['Read all pages', 'Join results']);
});
test('one and five stage methods use the shared panels while keeping their own report content',()=>{
 for(const count of [1,5]){const snapshot=buildDiagnosisWorkbench(generic(count),{methodSpecificArtifact:{format:'other-format',items:[1,2]}}, {},'/runs/example',text);
  assert.equal(snapshot.stages.length,count);assert.deepEqual(snapshot.stages.map(s=>s.id),Array.from({length:count},(_,i)=>'stage-'+i));
  assert.deepEqual(snapshot.panels.map(p=>p.kind),['activity','findings']);const report=snapshot.panels[1];assert.ok(report.kind==='findings');
  assert.equal(report.report.introduction?.[0].type,'markdown');assert.equal(report.report.introduction?.[1].type,'table');assert.deepEqual(report.report.additional,{entirelyDifferent:{items:[1,2]}});assert.equal(report.report.findings[0].category,'CUSTOM_CHECK');assert.equal(report.report.findings[0].name,'Custom conclusion');
 }
});
test('PR711 early exclusions keep the original skipped root-cause stage and empty report explanation',()=>{
 const snapshot=buildDiagnosisWorkbench(legacy(),{...artifacts,output:[],scan:[{step_index:2,fm_id:'exec.logic_error',level:'初筛排除',note:'Evidence excludes it'}]}, {},'/runs/example',text);
 assert.equal(snapshot.stages[2].state,'skipped');const panel=snapshot.panels[2];assert.ok(panel.kind==='findings');assert.equal(panel.report.findings.length,0);assert.ok(panel.report.empty?.description);
});
test('failure context remains attached to the active stage without publishing a final report',()=>{
 const run=legacy('failed');run.failure={code:'MODEL_COMPLETION_TRUNCATED',error_id:'error-123',request_id:'request-123',message:'Output limit',retryable:false};
 const snapshot=buildDiagnosisWorkbench(run,{...artifacts,output:undefined},{},'/runs/example',text);
 assert.equal(snapshot.stages[2].state,'failed');assert.equal(snapshot.panels[2].kind,'message');assert.match(snapshot.failure!.message,/MODEL_COMPLETION_TRUNCATED/);assert.match(snapshot.failure!.message,/error-123/);
});

test('a cancelled generic task keeps completed stages and marks its interrupted stage as cancelled',()=>{
 const run=generic(2);run.state='cancelled';run.protocol!.stages[1].state='skipped';delete run.protocol!.result;
 const snapshot=buildDiagnosisWorkbench(run,{}, {},'/runs/example',text);
 assert.deepEqual(snapshot.stages.map(stage=>stage.state),['completed','cancelled']);assert.equal(snapshot.panels[1].kind,'message');
});

test('team submission groups only authorized evidence by executed package and rejects version drift', async () => {
  const { groupTeamSkills, baselineKey, matchesTeamVersion, teamPlanRow, teamPlanHref, updateTeamDraft, isTeamDiagnosis } = await import('../../../../../apps/web/src/lib/modules/diagnosis/team-optimization');
  const one = { name: 'a', version: 1, digest: 'abc' };
  const two = { ...one, version: 2, digest: 'def' };
  const issue = { explanation: 'label', code: 'test', skill: one, evidence: [{ traceId: 'trace',
    artifact: { id: 'abc', revision: '1', digest: 'abc' } }] };
  const run: DiagnosisRun = { id: 'run', state: 'completed',
    capabilities: { skillOptimization: { available: true, eligibleFindings: [0, 1, 3] } },
    findings: [issue, issue, { ...issue, skill: two }, { ...issue, evidence: [] }] };
  const groups = groupTeamSkills(run, [[baselineKey(one), one], [baselineKey(two), two]]);
  assert.deepEqual(groups.map(g => g.items.map(i => i.index)), [[0, 1], []]);
  assert.equal(groupTeamSkills({ ...run, state: 'running' }, [[baselineKey(one), one]])[0].items.length, 0);
  const loaded = { name: 'a', version: 1, content: 'body', skill: { id: 'a', revision: '1', digest: 'abc' },
    files: ['SKILL.md'], fileContents: { 'SKILL.md': 'content' } };
  assert.equal(matchesTeamVersion(one, loaded), true);
  assert.equal(matchesTeamVersion(two, loaded), false);
  assert.equal(matchesTeamVersion(one, { ...loaded, fileContents: {} }), false);
  assert.equal(matchesTeamVersion({ ...one, digest: 'def' }, loaded), false);
  assert.equal(isTeamDiagnosis(run), false);
  const report = generic(1);
  report.capabilities = { ...run.capabilities!, skillVerification: { executionId: 'trace' } };
  assert.equal(isTeamDiagnosis(report), false, 'a single Agent can still run independent verification');
  report.protocol!.stages[0].details = { executionScope: 'team' };
  assert.equal(isTeamDiagnosis(report), true, 'team run with no recorded Skill');
  delete report.protocol!.stages[0].details;
  report.protocol!.result!.report.payload = { teamSkills: [
    { name: 'audit', agent: 'auditor', leader: false, traceId: 'trace', spanId: 'span', checks: [] },
  ] };
  assert.equal(isTeamDiagnosis(report), true, 'expert group without a leader Skill');
  report.protocol!.result!.report.payload = { teamSkills: [] };
  assert.equal(isTeamDiagnosis(report), true, 'empty team report');
  delete report.protocol!.result;
  report.protocol!.binding.descriptor.ref = { key: 'team-evidence', version: '1' };
  assert.equal(isTeamDiagnosis({ ...report, state: 'running' }), true);
  const archived: DiagnosisRun = { ...run, contexts: [{ schema: { type: 'experiment-case', version: '1' }, value: {
    experimentId: 'e', caseId: 'c', inputHash: 'hash', input: '', actualOutput: '', referenceOutput: null,
    interactionCount: 0, results: [{ id: 'r', evaluator: 'preset-team-checks', score: 0 }],
  } }] };
  assert.equal(isTeamDiagnosis(archived), true, 'legacy case with team scoring only');
  const { diagnosisSkillGroups } = await import('../../../../../apps/web/src/lib/modules/diagnosis/diagnosis-navigation');
  const row = { name: 'a', agent: 'auditor', leader: false, traceId: 'trace', spanId: 'load', executionSpanId: 'exec',
    baseline: one, checks: [{ status: 'failed', finding: 1 }] };
  const team = Object.assign(generic(1), archived);
  team.protocol!.result!.report.payload = { teamSkills: [row] };
  team.findings = [issue, { ...issue, code: 'TEAM_RULE_2', explanation: 'Check the receipt' }];
  assert.deepEqual(diagnosisSkillGroups(team).map(g => g.href), [
    '/skill-opt/a/1?diagnosis=run&finding=0', '/skill-opt/a/1?diagnosis=run&finding=1']);
  const reportView = buildDiagnosisWorkbench(team, {}, {}, '/', text).panels.find(panel => panel.kind === 'findings');
  assert.equal(reportView?.report.findings[1].skillGroup?.member, 'auditor');
  for (const traceId of ['trace', 'other-trace']) {
    team.protocol!.result!.report.payload = { teamSkills: [row, { ...row, traceId, executionSpanId: 'second' }] };
    assert.deepEqual(diagnosisSkillGroups(team), []);
  }
  assert.deepEqual(diagnosisSkillGroups(archived), []);
  const [a, b] = groups;
  let drafts = updateTeamDraft(new Map(), [a.id], { findings: [1], constraints: ' leader ' });
  assert.equal(teamPlanRow(a, drafts.get(a.id), loaded).checked, false);
  drafts = updateTeamDraft(drafts, [a.id], { checked: true });
  const target = teamPlanRow(a, drafts.get(a.id), loaded);
  assert.equal(target.checked, true);
  assert.deepEqual(target.selection, { findings: [1], constraints: 'leader' });
  assert.equal(teamPlanRow(a, drafts.get(a.id), 'unavailable').checked, false);
  assert.equal(teamPlanRow(b, drafts.get(a.id), loaded).checked, false);
  assert.equal(teamPlanRow(a, { ...drafts.get(a.id)!, findings: [0, 2] }, loaded).checked, false);
  assert.equal(teamPlanRow(a, { ...drafts.get(a.id)!, constraints: 'x'.repeat(8001) }, loaded).ready, false);

  const other = { name: 'audit', version: 1, digest: 'def' };
  const otherSnapshot = { ...loaded, name: other.name, skill: { ...loaded.skill, digest: other.digest } };
  const [, auditor] = groupTeamSkills({ ...run, findings: [issue, issue, { ...issue, skill: other }],
    capabilities: { skillOptimization: { available: true, eligibleFindings: [0, 1, 2] } } },
    [[a.id, one], [baselineKey(other), other]]);
  drafts = updateTeamDraft(drafts, [auditor.id], { findings: [2], constraints: 'audit' });
  drafts = updateTeamDraft(drafts, [a.id, auditor.id], { checked: true });
  const second = teamPlanRow(auditor, drafts.get(auditor.id), otherSnapshot);
  assert.equal(second.checked, true);
  assert.deepEqual(second.selection, { findings: [2], constraints: 'audit' });
  drafts = updateTeamDraft(drafts, [a.id], { checked: false });
  assert.deepEqual(teamPlanRow(a, drafts.get(a.id), loaded).selection, target.selection);
  drafts = updateTeamDraft(drafts, [auditor.id], { findings: [] });
  drafts = updateTeamDraft(drafts, [auditor.id], { findings: [2] });
  assert.equal(teamPlanRow(auditor, drafts.get(auditor.id), otherSnapshot).checked, false);
  assert.equal(teamPlanRow(auditor, drafts.get(auditor.id), otherSnapshot).key, second.key);

  const many = { ...a, items: Array.from({ length: 31 }, (_, index) => ({ ...a.items[0], index })) };
  const indexes = many.items.map(f => f.index);
  const bulk = { findings: indexes.slice(1).reverse(), checked: true, constraints: '' };
  assert.deepEqual(teamPlanRow(many, bulk, loaded).selection.findings, indexes.slice(1));
  assert.equal(teamPlanRow(many, bulk, loaded).checked, true);
  assert.equal(teamPlanRow(many, { ...bulk, findings: indexes }, loaded).checked, false);
  assert.notEqual(teamPlanRow(a, { ...drafts.get(a.id)!, constraints: 'changed' }, loaded).key, target.key);
  const batch = ['first+session', 'second&session'];
  assert.equal(teamPlanHref(batch[0], [batch[0]]), '#review=first%2Bsession');
  const link = new URLSearchParams(teamPlanHref(batch[1], batch).slice(1));
  assert.equal(link.get('review'), batch[1]);
  assert.deepEqual(link.getAll('plan'), batch, 'reviewing one plan preserves the batch');
  for (const locale of ['zh', 'en'] as const) {
    const translate = createTranslator(locale);
    assert.match(translate('team.selectedSkills', { count: 1, total: 2 }), /1.*2/);
    assert.match(translate('team.collapsed', { count: 1, total: 3 }), /3.*1/);
    assert.equal(translate('team.plan'), locale === 'zh' ? '集群优化计划' : 'Cluster optimization plan');
    assert.equal(translate('diagnosis.runParity.optimizationHistoryCount', { count: 1 }),
      translate('diagnosis.runParity.optimizationHistory') + ' (1)');
    assert.equal(translate('diagnosis.skillsVerification.generate'), locale === 'zh' ? '生成 Skills 分析' : 'Generate Skills analysis');
  }
});

test('cluster report splits a single root cause into member-specific optimization links, retaining unresolved advice', () => {
  const run = Object.assign(generic(1), legacy());
  const rows = ['dispatch', 'check'].map((name, i) => ({
    name, baseline: { name, version: 1, digest: 'sha256:' + String(i).repeat(64) },
    agent: i ? 'auditor' : 'team-leader', leader: !i, traceId: 't', spanId: 'load-' + i, checks: [],
  }));
  const actions = [
    { dimension: 'skill', action: 'Fix dispatch' }, { dimension: 'harness', action: 'Check delivery' },
    { dimension: 'skill', action: 'Fix check' }, { dimension: 'skill', action: 'Unverified load' },
  ];
  run.findings = [{ code: '2:exec.logic_error', explanation: finding.name, evidence: [] },
    ...rows.map((row, i) => ({ code: 'TEAM_ACTION_0_' + i * 2, explanation: finding.name, evidence: [],
      correctionGuidance: actions[i * 2].action, skill: row.baseline }))];
  run.protocol!.result!.report.payload = { teamSkills: rows,
    teamActions: [{ source: 0, finding: 1, actions: [0] }, { source: 0, finding: 2, actions: [2] }] };
  const render = (eligibleFindings: number[]) => {
    run.capabilities = { skillOptimization: { available: true, eligibleFindings } };
    const output = [{ step_index: 2, fm_list: [{ ...finding, fix: { ...finding.fix, actions } }] }];
    const panel = buildDiagnosisWorkbench(run, { ...artifacts, output }, {}, '/runs/r', text).panels[2];
    assert.ok(panel.kind === 'findings');
    assert.equal(panel.report.findings.length, 1);
    const repair = panel.report.findings[0].sections[2].block;
    assert.ok(repair.kind === 'fix');
    return repair;
  };
  const block = render([1, 2]);
  assert.deepEqual(block.teamSuggestions?.map(({ group, actions }) => [group.member, group.href, actions]), [
    ['leader', '/skill-opt/dispatch/1?diagnosis=' + run.id + '&finding=1', ['Fix dispatch']],
    ['auditor', '/skill-opt/check/1?diagnosis=' + run.id + '&finding=2', ['Fix check']],
  ]);
  assert.equal(block.needsTeamEvidence, true);
  assert.deepEqual(block.actions.map(a => a.text), ['Check delivery', 'Unverified load']);
  assert.deepEqual(render([1]).actions.map(a => a.text), ['Check delivery', 'Fix check', 'Unverified load']);
  actions[2].action = 'Mismatched guidance';
  assert.equal(render([1, 2]).teamSuggestions?.length, 1);
});

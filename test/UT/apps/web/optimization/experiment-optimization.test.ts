import test from 'node:test';
import assert from 'node:assert/strict';
import { findingExperimentHref, findingTitle, sourcePointRef, optimizationFindings, groupFindings, verificationSelection, sourceGroups, workflowStep, optimizationProgress, draftFiles, optimizationTargets,
  traceTargetFor, validTraceTarget, verificationDevices, manuallyVerified, findingSelection, verificationCaseGroups, sourceConfigurationIssue } from '../../../../../apps/web/src/lib/modules/optimization/experiment-optimization';
import type { WorkbenchExperiment } from '../../../../../apps/web/src/lib/api/modules/evaluation/workbench-evaluation';
import { createSkillCandidateClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-candidates';
import { createOptimizationClient } from '../../../../../apps/web/src/lib/api/modules/optimization/optimization';
import { getSidebarNavigation, isSidebarItemActive } from '../../../../../apps/web/src/components/shared/layout/sidebar-navigation';

test('Continuous Optimization opens the Skill optimization flow directly and keeps task links active', () => {
  const group = getSidebarNavigation(false).find(item => item.key === 'continuous-optimization');
  const entry = group?.children?.find(item => item.key === 'skill');
  assert.ok(entry);
  assert.equal(entry.href, '/skill-opt');
  assert.equal(entry.labelKey, 'optimization.experiments.title');
  assert.equal(isSidebarItemActive(entry, '/skill-opt'), true);
  assert.equal(isSidebarItemActive(entry, '/skill-opt/order-routing/2'), true);
  assert.equal(isSidebarItemActive(entry, '/skill-workbench'), false);
  assert.equal(isSidebarItemActive(entry, '/config/skills'), false);
});

test('Skill optimization prefers the active published version and never opens a session-only snapshot', () => {
  const draft = { name:'draft', activeVersion:0, versions:[{ version:0 }] };
  const live = { name:'orders', activeVersion:1, versions:[{ version:2 }, { version:1 }, { version:0 }] };
  const targets = optimizationTargets([draft, live, { ...live, name:'other', activeVersion:0 }]);
  assert.deepEqual(targets, [
    { name:'orders', version:1, versions:[2, 1] },
    { name:'other', version:2, versions:[2, 1] },
  ]);
  assert.deepEqual(optimizationTargets([]), []);
  assert.deepEqual(optimizationTargets([draft]), []);
});

const p = { category:'business' as const, title:'物流缺失', change:'返回无法确认', caseIds:['A102'], experimentId:'x', id:'1', experimentName:'first' };
const points = [p,{...p, id:'2', experimentId:'y'}, {...p, id:'3', experimentId:'y', change:'补查物流'}];
const device = { key:'node-1:build', agent:'build', hostname:'node-1', platform:'opencode', version:'1',
  supportsSkillSnapshot:true, supportsTriggerRouting:false, models:['alpha','beta'] };
const devices = verificationDevices([device, { ...device, key:'node-2:build', hostname:'node-2', models:['gamma'], maxTimeoutSeconds:75 },
  { ...device, key:'node-3:check', hostname:'node-3', agent:'check', models:[], maxTimeoutSeconds:600 }]);

function experiment(id: string, traceSource: WorkbenchExperiment['traceSource']): WorkbenchExperiment {
  return { id, name:id, traceSource, createdAt:'2026-12-01T00:00:00Z', status:'completed', caseCount:3, preset:'use-case',
    review:{ failed:1, findings:points.filter(point => point.experimentId === id), evaluators:['accuracy'] } };
}

test('optimization groups duplicate recommendations while retaining links and counting results by source', () => {
  const groups = groupFindings(points);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].points.map(row => row.id), ['1','2']);
  const experiments = [experiment('x','generate'), experiment('y','generate')];
  const selected = verificationSelection(points, experiments, [], new Map());
  assert.deepEqual(selected.plan, { sources:['x','y'] });
  assert.equal(selected.valid, true);
  assert.equal(selected.total, 6);
  assert.equal(verificationSelection(points, experiments.slice(1), [], new Map()).valid, false);
  assert.equal(verificationSelection([{...p,id:'removed'}], experiments, [], new Map()).valid, false);
  assert.equal(verificationSelection([{...p,traceSource:'existing'}], experiments, [], new Map()).valid, false);
});

test('trace targets use Skill devices and reject stale models, foreign instances and invalid timeouts', () => {
  const source = experiment('old-device', 'generate');
  source.review = { ...source.review!, host:'node-1', agent:'build', model:'gamma' };
  assert.equal(sourceConfigurationIssue(source, devices), 'sourceModelUnavailable');
  assert.equal(sourceConfigurationIssue(source, [{ ...device, models:[] }]), 'sourceModelUnavailable');
  assert.equal(sourceConfigurationIssue(source, []), 'sourceInstanceUnavailable');
  assert.equal(sourceConfigurationIssue(source, [{ ...device, supportsSkillSnapshot:false }]), 'sourceInstanceUnavailable');
  assert.equal(sourceConfigurationIssue(source, [{ ...device, agent:'plan' }]), 'sourceInstanceUnavailable');
  assert.equal(sourceConfigurationIssue({ ...source, review:{ ...source.review, host:undefined } }, []), undefined);
  const trigger = { ...source, preset:'trigger' as const };
  assert.equal(sourceConfigurationIssue(trigger, devices), 'sourceTriggerUnavailable');
  assert.equal(sourceConfigurationIssue(trigger, [{...device, supportsTriggerRouting:true, models:['gamma']}]), undefined);
  assert.equal(sourceConfigurationIssue({ ...source, traceSource:'existing' }, devices), undefined);
  assert.equal(sourceConfigurationIssue({ ...source, review:{ ...source.review, model:'alpha' } }, devices), undefined);
  assert.equal(sourceConfigurationIssue({ ...source, review:{ ...source.review, model:undefined } }, devices), undefined);
  assert.deepEqual(verificationDevices([device, device, { ...device, supportsSkillSnapshot:false, key:'offline' },
    { ...device, supportsTriggerRouting:true, key:'router' }, { ...device, agent:undefined, key:'missing' },
    { ...device, key:'', agent:'unavailable' }, { ...device, key:'slow', maxTimeoutSeconds:20 }]), [device]);
  assert.equal(traceTargetFor('x',devices,'build').executionTarget,'');
  const first = { ...traceTargetFor('x',devices,'build',device.key), model:'beta' };
  assert.equal(first.agentTimeoutSeconds,120);
  assert.equal(validTraceTarget(first,devices),true);
  const second = traceTargetFor('x',devices,'build','node-2:build');
  assert.equal(second.agentTimeoutSeconds,75);
  assert.equal(second.model,undefined);
  assert.equal(validTraceTarget({...second,model:first.model},devices),false);
  assert.equal(validTraceTarget({...second,agentTimeoutSeconds:76},devices),false);
  const other = traceTargetFor('x',devices,'check');
  assert.equal(other.executionTarget,'node-3:check');
  assert.equal(other.model,undefined);
  assert.equal(validTraceTarget({...first,agent:other.agent},devices),false);
  for (const value of [0,29,30.5,301,NaN]) assert.equal(validTraceTarget({...other,agentTimeoutSeconds:value},devices),false);
  for (const value of [30,120,300]) assert.equal(validTraceTarget({...other,agentTimeoutSeconds:value},devices),true);
});

test('each trace source has its own settings while dataset sources retain their original configuration', async () => {
  const x = { ...traceTargetFor('x',devices,'build',device.key), model:'alpha' };
  const y = traceTargetFor('y',devices,'check');
  const choices = new Map([['x',x],['y',y]]);
  const experiments = [experiment('x','existing'),experiment('y','existing')];
  assert.equal(verificationSelection(points,experiments,[],choices).valid,false);
  assert.equal(verificationSelection(points,experiments,devices,new Map()).missing.length,2);
  assert.equal(verificationSelection(points,experiments,devices,new Map([['x',x]])).missing[0].id,'y');
  assert.equal(verificationSelection(points,experiments,devices,new Map([['x',y],['y',x]])).valid,false);
  const both = verificationSelection(points,experiments,devices,choices);
  assert.equal(both.valid,true);
  assert.deepEqual(both.plan,{ sources:['x','y'],traceTargets:[x,y] });
  const mixed = verificationSelection(points,[experiments[0],experiment('y','generate')],devices,choices);
  assert.equal(mixed.valid,true);
  assert.deepEqual(mixed.plan,{ sources:['x','y'],traceTargets:[x] });

  // One recommendation is shared across two experiments. Excluding y must keep the trace and its settings.
  const pinned = experiment('y','generate');
  pinned.review = { ...pinned.review!, host:'node-1', agent:'build', model:'retired' };
  const sources = [experiments[0], pinned];
  const blocked = verificationSelection(points, sources, devices, choices);
  assert.equal(blocked.valid, false);
  assert.equal(blocked.rows[1].issue, 'sourceModelUnavailable');
  assert.equal(verificationSelection(points, sources, [...devices, {...device,models:['alpha','retired']}], choices).valid, true);
  const excluded = new Map(blocked.rows[1].matches.map(point => [point.id, false]));
  const remaining = findingSelection(points, undefined, excluded).points;
  assert.deepEqual(remaining, [p]);
  const filtered = verificationSelection(remaining, sources, devices, choices);
  assert.equal(filtered.valid, true);
  assert.deepEqual(filtered.plan, {sources:['x'],traceTargets:[x]});
  assert.equal(filtered.total, 3);
  assert.equal(verificationSelection([], sources, devices, choices).valid, false);
  const settings = { ...both.plan, maxRounds:2, scoreThreshold:80, goal:95, early:true, patience:1, protect:true };
  const refs = points.map(({ id }) => ({ diagnosisId: 'diagnosis-' + id, findingIndex: 0 }));
  const api = createOptimizationClient(async (url, init) => {
    if (String(url).endsWith('/retests')) {
      assert.deepEqual(JSON.parse(String(init?.body)),{ plan:{ ...settings, mode:'source_experiments' } });
      return Response.json({ id:'retest' });
    }
    assert.deepEqual(JSON.parse(String(init?.body)), {
      skill: { id:'orders', revision:'2', digest:'base' }, verificationMode:'platform', sourcePoints:refs,
    });
    return Response.json({ id:'candidate' });
  });
  assert.equal((await api.proposeFromExperiments('demo', { id:'orders', revision:'2', digest:'base' },
    refs, 'request', undefined, undefined, 'platform')).id, 'candidate');
  assert.equal((await api.verifySources('demo','candidate',settings,'verify')).id,'retest');
  assert.equal((await api.verifySources('demo','candidate',settings,'retry')).id,'retest');
});

test('single-round verification keeps the score threshold independent of early stopping and preserves old retries', async () => {
  const legacy = { sources:['x'], maxRounds:1, goal:100, early:false, patience:0, protect:true };
  const plans = [legacy, ...[0, 85, 100].map(scoreThreshold => ({ ...legacy, scoreThreshold }))];
  const requests: unknown[] = [];
  const api = createOptimizationClient(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)).plan);
    return Response.json({ id:'retest' });
  });
  for (const [i, plan] of plans.entries()) await api.verifySources('demo','candidate',plan,'verify-' + i);
  assert.deepEqual(requests, plans.map(settings => ({ ...settings, mode:'source_experiments' })));
});

test('a protected case can still pass and a failed case that also regresses gets one link', () => {
  assert.deepEqual(verificationCaseGroups({ failedCaseIds:['f','both'], protectedCaseIds:['p','both'] }), [
    { label:'failedAndProtected', ids:['both'] },
    { label:'protectedCases', ids:['p'] },
    { label:'failedCases', ids:['f'] },
  ]);
  assert.deepEqual(verificationCaseGroups({ failedCaseIds:['old'] }), [{ label:'failedCases', ids:['old'] }]);
  assert.deepEqual(verificationCaseGroups({}), []);
});

test('a task with multiple experiments retains the baseline before every independent set of rounds', () => {
  const items = [{id:'a2', optimization:{round:2,sourceExperimentId:'a'}},
    {id:'b1', optimization:{round:1,sourceExperimentId:'b'}},
    {id:'a1', optimization:{round:1,sourceExperimentId:'a'}}];
  const table=sourceGroups(items, [{id:'a'},{id:'b'}]);
  assert.deepEqual(table.rounds.map(item => item.id), ['a','a1','a2','b','b1']);
  assert.equal(table.missingSource,false);
  assert.equal(sourceGroups(items, [{id:'a'}]).missingSource,true);
  assert.equal(workflowStep(undefined),1);
  assert.equal(workflowStep('optimizing'),3);
  assert.deepEqual(optimizationProgress('optimizing'), { phase: 3, availableThrough: 3 });
  assert.deepEqual(optimizationProgress('optimizing', 4), { phase: 3, availableThrough: 3 });
  assert.equal(workflowStep('pending_retest'),2);
  assert.equal(workflowStep('retest_failed'),3);
  assert.equal(workflowStep('retest_passed'),3);
  assert.equal(workflowStep('published'),4);
  for (const status of ['published', 'retest_passed', 'manual_verified'] as const) {
    assert.deepEqual(optimizationProgress(status, 1), { phase: 1, availableThrough: 4 });
    assert.deepEqual(optimizationProgress(status, 3), { phase: 3, availableThrough: 4 });
    assert.deepEqual(optimizationProgress(status, 4), { phase: 4, availableThrough: 4 });
  }
  assert.deepEqual(optimizationProgress('retest_failed', 1), { phase: 1, availableThrough: 3 });
  assert.deepEqual(optimizationProgress(undefined, 2, true), { phase: 2, availableThrough: 2 });
  assert.deepEqual(optimizationProgress(undefined, 1, true), { phase: 1, availableThrough: 2 });
  assert.deepEqual(optimizationProgress('pending_retest', 3), { phase: 2, availableThrough: 2 });
  // A saved draft can return to strategy configuration and proceed to review before dispatch.
  assert.deepEqual(optimizationProgress('pending_retest', 2, false, true), { phase: 2, availableThrough: 3 });
  assert.deepEqual(optimizationProgress('pending_retest', 3, false, true), { phase: 3, availableThrough: 3 });
  assert.deepEqual(optimizationProgress('pending_retest', undefined, false, true), { phase: 3, availableThrough: 3 });
  assert.deepEqual(optimizationProgress('pending_retest', 4, false, true), { phase: 3, availableThrough: 3 });
  assert.deepEqual(optimizationProgress('manual_verified'), { phase: 4, availableThrough: 4 });
  assert.equal(manuallyVerified({ status:'pending_retest', verificationMode:'manual' }), false);
  assert.equal(manuallyVerified({ status:'published', verificationMode:'manual' }), true);
  assert.equal(manuallyVerified({ status:'published', verificationMode:'platform' }), false);
  assert.deepEqual(optimizationProgress('retesting'), { phase: 3, availableThrough: 3 });
  assert.deepEqual(optimizationProgress(undefined, 3), { phase: 1, availableThrough: 1 });
});

test('editing a candidate preserves unchanged files and respects removals without mutating the source', () => {
  const original = { 'SKILL.md':'old', 'rules.txt':'rules', 'deleted.txt':'delete' };
  const diff=[{path:'SKILL.md',after:'new'}, {path:'added.txt',after:'extra'}, {path:'deleted.txt'}];
  assert.deepEqual(draftFiles(original,diff,{'SKILL.md':'edited'}),
    {'SKILL.md':'edited','rules.txt':'rules','added.txt':'extra'});
  assert.throws(()=>draftFiles(original,diff,{'other.txt':'stray'}));
  assert.equal(original['SKILL.md'],'old');
});

test('Skill optimization groups equivalent diagnosis findings and preserves the sources of every case', () => {
  const fault = { ...p, category:'diagnosis', diagnosisId:'run-one', findingIndex:0, digest:'base', traceIds:['trace'], traceSource:'generate' as const };
  const other = { ...fault, id:'2', experimentId:'y', diagnosisId:'run-two', title:' 物流缺失 ', change:'返回无法确认。', caseIds:['A100'], traceSource:'existing' as const };
  const traceOnly = { ...fault, id:'3', experimentId:undefined, experimentName:undefined, traceSource:undefined, caseIds:[], diagnosisId:'run-three', change:'转人工' };
  const source = experiment('x','generate');
  source.review!.findings = [];
  const items = optimizationFindings([fault, other, fault, traceOnly]);
  assert.deepEqual(items, [fault, other, traceOnly]);
  // A matching recommendation in another diagnosis must not add its experiment to this replay.
  const fromReport = findingSelection([traceOnly, other, fault], [fault.id], new Map());
  assert.deepEqual(fromReport.points, [fault]);
  assert.deepEqual(fromReport.groups[0].points, [fault, other]);
  assert.deepEqual(verificationSelection(fromReport.points, [source], devices, new Map()).plan.sources, ['x']);
  assert.deepEqual(findingSelection(items, [], new Map()).points, []);
  assert.deepEqual(findingSelection(items, undefined, new Map()).points, items);
  assert.deepEqual(findingSelection(items, [fault.id], new Map([[other.id, true]])).points, [fault, other]);
  assert.deepEqual(findingSelection(items, [fault.id], new Map([[fault.id, false]])).points, []);
  const team = { member:'auditor', traceId:'trace', spanId:'load', executionSpanId:'worker', caseCount:3 };
  const audit = { ...fault, id:'audit', team, diagnosisId:'audit', experimentId:'team-source', traceSource:undefined };
  const collect = { ...audit, id:'collect', diagnosisId:'collect', team: { ...team, member:'collector' } };
  assert.equal(findingTitle({ title: 'auditor · Check stock', team }), 'Check stock');
  assert.equal(findingTitle({ title: 'leader · Keep IDs', team: { ...team, member: 'leader' } }), 'Keep IDs');
  assert.equal(findingTitle({ title: 'other · Check stock', team }), 'other · Check stock');
  assert.equal(findingTitle({ title: 'auditor · Check stock' }), 'auditor · Check stock');
  assert.equal(groupFindings([fault, audit, collect]).length, 1);
  assert.deepEqual(findingSelection([fault, audit], undefined, new Map()).points, [fault, audit]);
  const selected = findingSelection([fault, audit, collect], [audit.id], new Map()).points;
  assert.deepEqual(selected, [audit]);
  assert.deepEqual(verificationSelection(selected, [], [], new Map()).rows, []);
  assert.deepEqual(verificationSelection([audit, fault], [source], devices, new Map()).plan.sources, ['x']);
  const groups = groupFindings(items);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].points.map(sourcePointRef), [{ diagnosisId:'run-one', findingIndex:0 }, { diagnosisId:'run-two', findingIndex:0 }]);
  const mixed = verificationSelection(items, [source], devices, new Map());
  assert.deepEqual(mixed.plan.sources, ['x','y']);
  assert.equal(mixed.rows[0].issue, undefined);
  assert.equal(mixed.missing.length, 1);
  const target = traceTargetFor('y',devices,'build',device.key);
  assert.equal(verificationSelection(items, [source], devices, new Map([['y',target]])).valid, true);
  assert.deepEqual(verificationSelection([{ ...fault, traceSource:undefined },traceOnly], [], [], new Map()).rows, []);
  const saved = { ...p, digest:'old', title:'original' };
  assert.deepEqual(optimizationFindings([fault], [saved]), [saved]);
  // Old records remain readable, but cannot seed a new task without a confirmed diagnostic finding.
  assert.equal(sourcePointRef(saved), undefined);
  const invalid = [saved, { ...fault, findingIndex:undefined }, { ...fault, findingIndex:-1 },
    { ...fault, diagnosisId:'' }, { ...fault, category:'business' }];
  assert.deepEqual(optimizationFindings([...invalid, traceOnly]), [traceOnly]);
});

test('Skill diagnosis pagination follows empty pages for the selected version and preserves finding zero', async () => {
  const urls: string[] = [];
  const fault = { id:'f', diagnosisId:'d', findingIndex:0, category:'diagnosis', caseIds:[], title:'title', change:'fix' };
  const api = createSkillCandidateClient(async path => {
    urls.push(String(path));
    return Response.json(urls.length === 1 ? { points:[], nextCursor:'after+run' } : { points:[fault] });
  });
  assert.deepEqual(await api.diagnosisPoints('default', 'orders', 2), [fault]);
  assert.ok(urls[0].endsWith('/skills/orders/optimizations?version=2&diagnosisPoints=true'));
  assert.equal(urls[1],urls[0] + '&cursor=after%2Brun');
});

test('one experiment link opens the first related case and never invents an experiment for a trace', () => {
  const related = { ...p, experimentId:'exp+1', caseIds:['A/102', 'B'], traceIds:['t-1'] };
  assert.equal(findingExperimentHref(related), '/experiments/exp%2B1/cases/A%2F102');
  const fault = { ...related, diagnosisId:'run', findingIndex:0 };
  assert.equal(findingExperimentHref(fault), '/experiments/exp%2B1/cases/A%2F102');
  assert.equal(findingExperimentHref({ ...related, caseIds:[] }), '/experiments/exp%2B1');
  assert.equal(findingExperimentHref({ ...fault, experimentId:undefined, caseIds:[] }), undefined);
});

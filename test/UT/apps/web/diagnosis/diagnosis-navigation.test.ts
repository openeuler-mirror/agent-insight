import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diagnosisWorkspaceHref, diagnosisReportHref, safeDiagnosisReturnTo, diagnosisSearchValue, diagnosisSkillGroups } from '../../../../../apps/web/src/lib/modules/diagnosis/diagnosis-navigation';
import type { DiagnosisRun } from '../../../../../apps/web/src/lib/api/modules/diagnosis/diagnosis';
const trace='0123456789abcdef0123456789abcdef';
test('a report links only eligible suggestions to the executed Skill version and diagnosis', () => {
  const skill = { name: 'Order lookup', version: 1, digest: 'original' };
  const finding = { code: 'error', explanation: 'Missing status\n[step 2] evidence', correctionGuidance: 'Return unknown',
    skill, evidence: [{ artifact: { id: 'proof', revision: '1', digest: 'data' } }] };
  const run: DiagnosisRun = { id: 'run&1', state: 'completed',
    capabilities: { skillOptimization: { available: true, eligibleFindings: [0, 2, 3, 4, 5, 6, 7] } },
    findings: [finding, { ...finding, explanation: 'not eligible' },
      { ...finding, explanation: 'Retry', correctionGuidance: undefined },
      { ...finding, skill: { ...skill, version: 2, digest: 'second' } },
      { ...finding, skill: { ...skill, name: 'delivery' } },
      { ...finding, skill: { ...skill, version: 0 } }, { ...finding, skill: { ...skill, digest: undefined } },
      { ...finding, explanation: ' ' }] };
  const groups = diagnosisSkillGroups(run);
  assert.deepEqual(groups.map(g => g.href), ['/skill-opt/Order%20lookup/1?diagnosis=run%261',
    '/skill-opt/Order%20lookup/2?diagnosis=run%261', '/skill-opt/delivery/1?diagnosis=run%261']);
  assert.deepEqual(groups[0].suggestions, [{ findingIndex: 0, title: 'Missing status', guidance: 'Return unknown' },
    { findingIndex: 2, title: 'Retry' }]);
  assert.deepEqual(groups.map(group => group.suggestions.map(item => item.findingIndex)), [[0, 2], [3], [4]]);
  assert.deepEqual(diagnosisSkillGroups({ ...run, state: 'running' }), []);
  assert.deepEqual(diagnosisSkillGroups({ ...run, capabilities: undefined }), []);
  assert.deepEqual(diagnosisSkillGroups({ ...run, findings: [] }), []);
});
test('all new diagnosis links use the current workspace and preserve their execution',()=>{
 const href=new URL(diagnosisWorkspaceHref(trace,'/trace'),'https://example.test');
 assert.equal(href.pathname,'/diagnosis');assert.equal(href.searchParams.get('executionId'),trace);
 assert.equal(href.searchParams.get('returnTo'),'/trace');assert.equal(diagnosisWorkspaceHref(),'/diagnosis');
 assert.equal(new URL(diagnosisReportHref('run-id','/diagnosis'),'https://example.test').searchParams.get('returnTo'),'/diagnosis');
});
test('removed pages and report loops cannot become diagnosis return destinations',()=>{
 for(const unsafe of ['/fault','/fault?executionId='+trace,'/diagnosis/runs/new','/diagnosis?runId=other','//example.com','/\\example.com','/%2fexample.com','/v1/auth/idaas-oauth/callback'])assert.equal(safeDiagnosisReturnTo(unsafe,'/diagnosis'),'/diagnosis');
 assert.equal(safeDiagnosisReturnTo('/trace/'+trace+'?spanId=tool','/diagnosis'),'/trace/'+trace+'?spanId=tool');
 assert.equal(safeDiagnosisReturnTo('/diagnosis?executionId='+trace,'/trace'),'/diagnosis?executionId='+trace);
});
test('invalid or repeated query values cannot override a selected execution',()=>{
 assert.equal(diagnosisSearchValue({executionId:['a','b']},'executionId'),undefined);
 assert.equal(diagnosisSearchValue({executionId:'   '},'executionId'),undefined);
 assert.equal(diagnosisSearchValue(new URLSearchParams({executionId:trace}),'executionId'),trace);
});
test('experiment reports return to their case while rejecting unrelated and unsafe destinations',()=>{
 assert.equal(safeDiagnosisReturnTo('/experiments/benchmark-1','/diagnosis'),'/experiments/benchmark-1');
 const destination='/experiments/experiment-1/cases/'+trace;
 const href=new URL(diagnosisReportHref('run-id',destination),'https://example.test');
 assert.equal(safeDiagnosisReturnTo(href.searchParams.get('returnTo')??undefined,'/diagnosis'),destination);
 for(const unsafe of ['/experiments','/experiments/exp/cases','/experiments/exp/cases/%2fexample.com',
   '/experiments/exp/cases/..','https://example.com/experiments/exp/cases/case'])
  assert.equal(safeDiagnosisReturnTo(unsafe,'/diagnosis'),'/diagnosis');
});

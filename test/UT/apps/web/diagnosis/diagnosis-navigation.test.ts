import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diagnosisWorkspaceHref, diagnosisReportHref, safeDiagnosisReturnTo, diagnosisSearchValue } from '../../../../../apps/web/src/lib/modules/diagnosis/diagnosis-navigation';
const trace='0123456789abcdef0123456789abcdef';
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

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExecutionDiagnosisApi } from '../../../../../apps/web/src/lib/api/modules/diagnosis/execution-diagnosis';
import { createAnalysisMatchApi } from '../../../../../apps/web/src/lib/api/modules/diagnosis/analysis-match';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('scopes debug, rerun and deletion to the exact execution without spoofing user identity', async () => {
  const calls: unknown[] = [];
  const api = createExecutionDiagnosisApi(async (url, init) => {
    const headers = new Headers(init?.headers);
    calls.push([url, init?.method, init?.body, headers.get('idempotency-key')]);
    return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ row: null, report: null });
  });
  await api.report('team #1','e+1');
  await api.run('team #1','e+1',true,'replay');
  await api.remove('team #1','e+1');
  assert.deepEqual(calls, [
    ['/v1/projects/team%20%231/diagnosis/executions/e%2B1/trace-diagnosis',undefined,undefined,null],
    ['/v1/projects/team%20%231/diagnosis/executions/e%2B1/trace-diagnosis','POST','{"force":true}','replay'],
    ['/v1/projects/team%20%231/diagnosis/executions/e%2B1/trace-diagnosis','DELETE',undefined,null],
  ]);
});

test('keeps diagnosis and independent Skills verification separate with the original error identifiers', async () => {
  const api = createExecutionDiagnosisApi(async (url, init) => {
    assert.equal(url, '/v1/projects/p/diagnosis/executions/e/trace-diagnosis/skills-analysis');
    assert.equal(init?.method,'POST');
    return Response.json({ code:'FORBIDDEN', message:'不可执行', error_id:'e1', request_id:'r1', retryable:false }, {status:403});
  });
  await assert.rejects(api.runSkills('p','e',false,'key'), e => e instanceof ApiRequestError && e.details.request_id === 'r1');
});

test('routes archived flow matching and dynamic-only analysis to the same scoped resource', async () => {
  const api = createAnalysisMatchApi(async (url, init) => {
    assert.equal(url, '/v1/projects/p/diagnosis/executions/e%2Fa/analyze-match');
    if (init?.method === 'POST') {
      assert.deepEqual(JSON.parse(String(init?.body)), {mode:'dynamic'});
      return Response.json({ analyzed:true, mode:'dynamic', dynamicMermaid:'flowchart TD', interactionCount:3 });
    }
    return Response.json({ analyzed:false });
  });
  assert.deepEqual(await api.read('p','e/a'), {analyzed:false});
  assert.equal((await api.run('p','e/a','dynamic')).analyzed,true);
});

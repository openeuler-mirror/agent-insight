import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDebugWorkbenchApi } from '../../../../../apps/web/src/lib/api/modules/diagnosis/debug-workbench';

test('isolates debug execution, polling, and diagnosis by encoded project and record IDs', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const api = createDebugWorkbenchApi(async (input, init) => {
    calls.push({ url: String(input), init });
    if (calls.length === 1) return Response.json({ jobId: 'job/1' }, { status: 202 });
    if (calls.length === 2) return Response.json({ status: 'completed', sessionId: 's', output: 'answer', tokenUsage: 42 });
    return Response.json({ diagnosis: { mode: 'fallback', problem: 'missing', suggestion: 'run more', warningCode: 'MODEL_UNAVAILABLE' } });
  });
  assert.equal(await api.start('project 1', { query: 'question', mode: 'grayscale', tagSkill: 'candidate' }, 'replay'), 'job/1');
  assert.deepEqual(await api.job('project 1', 'job/1'), { status: 'completed', sessionId: 's', output: 'answer', tokenUsage: 42 });
  assert.equal((await api.diagnoseSkill('project 1', 'tool/name', 4, 'diag')).warningCode, 'MODEL_UNAVAILABLE');
  assert.deepEqual(calls.map(call => call.url), [
    '/v1/projects/project%201/diagnosis/execute',
    '/v1/projects/project%201/diagnosis/execute/job%2F1',
    '/v1/projects/project%201/diagnosis/skill-library/tool%2Fname/analysis-diagnosis',
  ]);
  assert.equal(new Headers(calls[0].init?.headers).get('Idempotency-Key'), 'replay');
  assert.equal(calls[2].init?.body, '{"version":4}');
});

test('round trips the selected versions and executed history, and deletes by scoped ID', async () => {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const saved = {
    id: 'history/a', createdAt: '2026-11-28T00:00:00Z', skillName: 'test', query: 'question',
    versionA: null, versionB: 2, temperature: 0.3, results: [{ jobId: 'b', side: 'b' as const, output: 'answer' }],
  };
  const api = createDebugWorkbenchApi(async (input, init) => {
    calls.push({ url: new URL(String(input), 'https://web.test'), init });
    if (calls.length === 1) return Response.json({ items: [saved] });
    if (calls.length === 2) return Response.json(saved, { status: 201 });
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(await api.history('p', 'test'), { items: [saved] });
  assert.deepEqual(await api.saveHistory('p', saved, 'save'), saved);
  await api.deleteHistory('p', saved.id);
  assert.equal(calls[0].url.searchParams.get('skillName'), 'test');
  assert.equal(calls[2].url.pathname, '/v1/projects/p/diagnosis/history/history%2Fa');
  assert.equal(calls[2].init?.method, 'DELETE');
});

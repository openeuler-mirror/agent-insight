import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvaluationConfigApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-config';

test('sends typed configuration and uploads an optional document without overriding the multipart boundary', async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const api = createEvaluationConfigApi(async (input, init) => {
    calls.push({ path: String(input), init });
    return Response.json({ id: 'config/a', parseStatus: 'parsing' }, { status: 202 });
  });
  await api.create('a/b', { datasetType: 'routing', query: 'route', expectedSkills: [{ skill: 'service', version: 0 }] }, undefined, 'a');
  await api.create('a/b', { datasetType: 'outcome', skill: 'service', skillVersion: 0 },
    new File(['answer'], 'example.txt'), 'b');
  assert.deepEqual(calls.map(call => call.path), ['/v1/projects/a%2Fb/evaluation/config/create', '/v1/projects/a%2Fb/evaluation/config/create']);
  assert.equal((JSON.parse(String(calls[0].init?.body)).expectedSkills[0]).version, 0);
  assert.equal(new Headers(calls[1].init?.headers).get('Content-Type'), null);
  assert.equal((calls[1].init?.body as FormData).get('skillVersion'), '0');
  assert.equal(((calls[1].init?.body as FormData).get('document') as File).name, 'example.txt');
});

test('uses the scoped status resource and keeps separate bulk replacement, reparse and backfill actions', async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const api = createEvaluationConfigApi(async (input, init) => {
    calls.push({ path: String(input), init });
    return Response.json({ id: 'x/17', parseStatus: 'parsing', success: true, results: [], items: [] });
  });
  await api.list('project');
  await api.status('project', 'x/17');
  await api.replace('project', [{ datasetType: 'outcome', skill: 'example', standardAnswer: 'answer' }], 'a');
  await api.reparse('project', 'x/17', 'b');
  await api.backfill('project', { limit: 10, concurrency: 2, includeCompleted: false, allUsers: false }, 'c');
  assert.deepEqual(calls.map(call => call.path), [
    '/v1/projects/project/evaluation/config', '/v1/projects/project/evaluation/configs/x%2F17/status',
    '/v1/projects/project/evaluation/config', '/v1/projects/project/evaluation/config/reparse',
    '/v1/projects/project/evaluation/config/backfill-routing',
  ]);
  assert.deepEqual(JSON.parse(String(calls[3].init?.body)), { id: 'x/17' });
});

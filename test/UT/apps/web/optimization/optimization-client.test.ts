import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiRequestError, errorMessage } from '../../../../../apps/web/src/lib/api/observation';
import { createOptimizationClient } from '../../../../../apps/web/src/lib/api/optimization';

test('loads Skill versions, project-scoped file paths and optimization points', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const client = createOptimizationClient(async (input, init) => {
    calls.push(String(input));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, controller.signal);
    return Response.json({});
  });
  await client.listSkills('p/1', controller.signal, 'next/page');
  await client.getVersion('p/1', 'team/skill', 2, controller.signal);
  await client.getFile('p/1', 'team/skill', 2, 'docs/测试.md', controller.signal);
  await client.listPoints('p/1', 'team/skill', 2, controller.signal);
  assert.deepEqual(calls, [
    '/v1/projects/p%2F1/optimization/skills?cursor=next%2Fpage',
    '/v1/projects/p%2F1/optimization/skills/team%2Fskill/versions/2',
    '/v1/projects/p%2F1/optimization/skills/team%2Fskill/versions/2/files/docs%2F%E6%B5%8B%E8%AF%95.md',
    '/v1/projects/p%2F1/optimization/skill-library/team%2Fskill/optimization-points?version=2&includeResolved=true',
  ]);
});

test('submits the pinned Skill revision and shows identifiers for backend failures', async () => {
  const error = { code: 'DIAGNOSIS_NOT_READY', error_id: 'error-1', request_id: 'request-1', message: '诊断未完成', retryable: false };
  const skill = { id: 'skill-2', revision: 'v2', digest: 'sha256:digest' };
  const client = createOptimizationClient(async (input, init) => {
    assert.equal(input, '/v1/projects/p/optimization/candidates');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'submit-2');
    assert.deepEqual(JSON.parse(String(init?.body)), { diagnosisId: 'diagnosis-1', skill });
    return Response.json(error, { status: 409 });
  });
  await assert.rejects(client.proposeCandidate('p', 'diagnosis-1', skill, 'submit-2'), (failure: unknown) => {
    assert.ok(failure instanceof ApiRequestError);
    assert.match(errorMessage(failure), /DIAGNOSIS_NOT_READY.*error-1.*request-1/);
    return true;
  });
});

test('rejects non-canonical file paths before requesting a preview', async () => {
  const client = createOptimizationClient(async () => {
    assert.fail('unexpected request');
  });
  await assert.rejects(client.getFile('p', 'skill', 1, '../SKILL.md'), /WEB_INVALID_FILE_PATH/);
});

test('retains managed Skill filters, file snapshots, explicit public source, and version statistics on their canonical routes', async () => {
  const paths: string[] = [];
  const api = createOptimizationClient(async url => {
    paths.push(String(url));
    return Response.json({});
  });
  await api.listSkills('p 1', undefined, undefined, { search: 'Agent tests', category: 'Quality', source: 'generated', page: 2, pageSize: 9 });
  await api.getVersion('p 1', 'Skill', 0, undefined, true);
  await api.getFile('p 1', 'Skill', 0, 'docs/手册.md', undefined, null);
  await api.listVersionStatistics('p 1', 'Skill');

  const base = '/v1/projects/p%201/optimization/skills';
  assert.deepEqual(paths, [
    base + '?search=Agent+tests&category=Quality&source=generated&page=2&pageSize=9',
    base + '/Skill/versions/0?includeFiles=true',
    base + '/Skill/versions/0/files/docs%2F%E6%89%8B%E5%86%8C.md?sourceOwner=',
    base + '/Skill/versions',
  ]);
});

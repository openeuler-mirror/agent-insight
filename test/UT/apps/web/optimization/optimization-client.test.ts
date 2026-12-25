import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiRequestError, errorMessage } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { createOptimizationClient } from '../../../../../apps/web/src/lib/api/modules/optimization/optimization';
import { optimizationNameFromSegment } from '../../../../../apps/web/src/lib/modules/optimization/skill-optimization-workspace';

test('decodes one Skill route segment and rejects malformed, nested or unsafe encodings', () => {
  for (const name of ['新会话-0cd4e557', '排查 Disk 1.0', 'checking-security']) {
    assert.equal(optimizationNameFromSegment(encodeURIComponent(name)), name);
    assert.equal(optimizationNameFromSegment(name), name);
  }
  for (const invalid of ['%E6%96', 'A%2FB', 'A%5CB', '%25E6%2596%25B0', '..', '%20', 'a'.repeat(129)]) {
    assert.equal(optimizationNameFromSegment(invalid), undefined);
  }
});

test('loads Skill versions and project-scoped file paths', async () => {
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
  assert.deepEqual(calls, [
    '/v1/projects/p%2F1/optimization/skills?cursor=next%2Fpage',
    '/v1/projects/p%2F1/optimization/skills/team%2Fskill/versions/2',
    '/v1/projects/p%2F1/optimization/skills/team%2Fskill/versions/2/files/docs%2F%E6%B5%8B%E8%AF%95.md',
  ]);
});

test('submits the pinned Skill revision and selected diagnosis findings and shows identifiers for backend failures', async () => {
  const error = { code: 'DIAGNOSIS_NOT_READY', error_id: 'error-1', request_id: 'request-1', message: '诊断未完成', retryable: false };
  const skill = { id: 'skill-2', revision: '2', digest: 'sha256:digest' };
  const selection = { findings: [0, 2], constraints: 'Keep the output format unchanged.' };
  const controller = new AbortController();
  const client = createOptimizationClient(async (input, init) => {
    assert.equal(input, '/v1/projects/p/optimization/candidates');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.signal, controller.signal);
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'submit-2');
    assert.deepEqual(JSON.parse(String(init?.body)), { diagnosisId: 'diagnosis-1', skill, selection });
    return Response.json(error, { status: 409 });
  });
  await assert.rejects(client.proposeCandidate('p', 'diagnosis-1', skill, 'submit-2', selection, controller.signal), (failure: unknown) => {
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

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillLibraryClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-library';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('uses the project which owns the Skill and the name-selected log cursor', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const client = createSkillLibraryClient(async (path, init) => {
    calls.push(String(path));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, controller.signal);
    return Response.json(String(path).includes('/by-name?')
      ? { name: 'platform/ops', description: '示例', activeVersion: 2, versions: [] }
      : { items: [], nextCursor: 'later' });
  });
  assert.equal((await client.getSkill('enabled/project', 'platform/ops', controller.signal)).activeVersion, 2);
  assert.equal((await client.listLogs('enabled/project', 'platform/ops', controller.signal, 'cursor:2')).nextCursor, 'later');
  await client.listLogs('enabled/project', 'platform/ops', controller.signal, 'cursor:200', 2, 200);
  assert.deepEqual(calls, [
    '/v1/projects/enabled%2Fproject/optimization/skills/by-name?name=platform%2Fops',
    '/v1/projects/enabled%2Fproject/optimization/skills/logs?skill=platform%2Fops&limit=50&cursor=cursor%3A2',
    '/v1/projects/enabled%2Fproject/optimization/skills/logs?skill=platform%2Fops&limit=200&cursor=cursor%3A200&version=2',
  ]);
});

test('retains not-found diagnostics and rejects an invalid success envelope', async () => {
  const details = { code: 'SKILL_NOT_FOUND', error_id: 'error-1', request_id: 'request-1', message: '未找到 Skill', retryable: false };
  const missing = createSkillLibraryClient(async () => Response.json(details, { status: 404 }));
  await assert.rejects(missing.getSkill('p', 'skill'), (error: unknown) =>
    error instanceof ApiRequestError && error.details.error_id === details.error_id);
  const invalid = createSkillLibraryClient(async () => Response.json({ items: 'invalid' }));
  await assert.rejects(invalid.listLogs('p', 'skill'), /WEB_API_RESPONSE_ERROR/);
});

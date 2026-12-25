import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEvaluationVersion } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-details';
import { createVersionManagementApi } from '../../../../../apps/web/src/lib/api/modules/observation/version-management';

test('lists tags in the project and edits by encoded id without spoofing a username', async () => {
  const calls: [string, RequestInit | undefined][] = [];
  const api = createVersionManagementApi(async (input, init) => {
    calls.push([String(input), init]);
    return calls.length === 1 ? Response.json({ items: [] }) : Response.json({ id: 'a+b' });
  });
  assert.deepEqual(await api.tags('team #1'), []);
  const draft = { name: '2026.11', description: '', kind: 'version' as const, color: '#6366f1' };
  await api.save('team #1', draft, 'a+b');
  assert.equal(calls[0][0], '/v1/projects/team%20%231/observation/tags');
  assert.equal(calls[1][0], '/v1/projects/team%20%231/observation/tags/a%2Bb');
  assert.equal(calls[1][1]?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(calls[1][1]?.body)), draft);
});

test('reads the confirmed tag and its recorded binding count after a save', async () => {
  const draft = { name: 'release-2', description: '', kind: 'version' as const, color: '#6366f1' };
  const updated = { ...draft, id: 'release-id', description: null, usageCount: 3 };
  const api = createVersionManagementApi(async () => Response.json(updated));

  assert.deepEqual(await api.saveDetails('default', draft, updated.id), updated);
  await assert.rejects(api.saveDetails('default', draft, 'another-tag'), /WEB_API_RESPONSE_ERROR/);
});

test('resolves a version for the legacy evaluation detail deep link', async () => {
  const version = await readEvaluationVersion('team', 'ref#1', undefined, async input => {
    assert.equal(input, '/v1/projects/team/evaluation/evaluations/ref%231');
    return Response.json({ evaluation: { skillName: 'analysis+dataset', version: 2 } });
  });
  assert.deepEqual(version, { skillName: 'analysis+dataset', version: 2 });
});

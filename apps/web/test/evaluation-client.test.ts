import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvaluationClient } from '../src/lib/api/evaluation';

test('requests a specific saved dataset version with project and session scope', async () => {
  const api = createEvaluationClient(async (path, init) => {
    assert.equal(path, '/v1/projects/my%20project/evaluation/datasets/d123?revision=12');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ id: 'd123', revision: '12' });
  });
  assert.equal((await api.get('my project', 'd123', '12')).revision, '12');
});

test('replacements supply a version precondition and operation key', async () => {
  const api = createEvaluationClient(async (path, init) => {
    assert.equal(path, '/v1/projects/my-project/evaluation/datasets/d123');
    assert.equal(init?.method, 'PATCH');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('If-Match'), '"3"');
    assert.equal(headers.get('Idempotency-Key'), 'request-123');
    assert.equal(JSON.parse(String(init?.body)).name, 'My Cases');
    return Response.json({ id: 'd123', revision: '4' });
  });
  const result = await api.replace('my-project', 'd123', '3', { name: 'My Cases' }, 'request-123');
  assert.equal(result.revision, '4');
});

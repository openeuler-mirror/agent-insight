import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiagnosisClient } from '../../../../../apps/web/src/lib/api/diagnosis';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

test('pins the selected Trace revision and submits only the approved evidence fields', async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const signal = new AbortController().signal;
  const artifact = { id: 'artifact', revision: '1', digest: 'sha256:digest' };
  const client = createDiagnosisClient(async (path, init) => {
    calls.push({ path: String(path), init });
    return calls.length === 1
      ? Response.json({ traceId: 'trace/a', revision: 'selected', artifact: { ...artifact, projectId: 'project/b', sizeBytes: 12 } })
      : Response.json({ id: 'diagnosis/1' }, { status: 202 });
  });
  assert.deepEqual(await client.startForTrace('project/b', 'trace/a', 'selected', 'operation', signal), { id: 'diagnosis/1' });
  assert.deepEqual(calls.map(({ path }) => path), [
    '/v1/projects/project%2Fb/observation/traces/trace%2Fa/snapshots',
    '/v1/projects/project%2Fb/diagnosis/runs',
  ]);
  assert.deepEqual(calls.map(({ init }) => JSON.parse(String(init?.body))), [
    { revision: 'selected' }, { evidence: [{ artifact, traceId: 'trace/a' }] },
  ]);
  for (const { init } of calls) {
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, signal);
    assert.equal(new Headers(init?.headers).get('idempotency-key'), 'operation');
  }
});

test('keeps platform diagnostics and identifies unavailable migration routes', async () => {
  const envelope = { code: 'DIAGNOSIS_FORBIDDEN', error_id: 'error', request_id: 'request', message: '没有诊断权限', retryable: false };
  const forbidden = createDiagnosisClient(async path => {
    assert.equal(path, '/v1/projects/project/diagnosis/runs/diagnosis%2F1');
    return Response.json(envelope, { status: 403 });
  });
  await assert.rejects(forbidden.getRun('project', 'diagnosis/1'), (error: unknown) =>
    error instanceof ApiRequestError && error.status === 403 && error.details.error_id === 'error');
  const unavailable = createDiagnosisClient(async () => Response.json({ code: 'NOT_FOUND' }, { status: 404 }));
  await assert.rejects(unavailable.getRun('project', 'diagnosis'), { status: 404, message: /WEB_API_RESPONSE_ERROR/ });
  const wrongRun = createDiagnosisClient(async () => Response.json({ id: 'another-run', state: 'running' }));
  await assert.rejects(wrongRun.getRun('project', 'diagnosis'), /WEB_API_RESPONSE_ERROR/);
});

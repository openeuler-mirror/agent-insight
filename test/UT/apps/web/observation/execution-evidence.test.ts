import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExecutionEvidence } from '../../../../../apps/web/src/lib/api/modules/observation/execution-evidence';

test('loads session and reliability evidence in project scope', async () => {
  const calls: [string, string | undefined, string | undefined][] = [];
  const api = createExecutionEvidence(async (input, init) => {
    calls.push([String(input), init?.method, init?.body as string | undefined]);
    return Response.json({});
  });
  await api.session('p', 'e#1');
  await api.reliability('p', 'e#1');
  assert.deepEqual(calls, [
    ['/v1/projects/p/observation/session?executionId=e%231', undefined, undefined],
    ['/v1/projects/p/observation/executions/e%231/reliability', undefined, undefined],
  ]);
});

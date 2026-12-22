import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClientErrorIngest } from '../../../../../apps/web/src/lib/shared/server/client-errors';
import type { LogFields } from '../../../../../packages/core/foundation/common/logging/logger';

test('Web diagnostics correlate the browser error without accepting cross-origin or unbounded data', async () => {
  const records: LogFields[] = [];
  const ingest = createClientErrorIngest({ log: (_level, _message, fields) => records.push(fields) });
  const errorId = 'deadbeef-1234-4567-890a-123456789abc';
  const event = { code: 'WEB_NETWORK_UNAVAILABLE', errorId, message: 'untrusted private text' };
  async function send(value: unknown, origin = 'https://platform.local') {
    return ingest(new Request('https://platform.local/client-errors', { method: 'POST', body: JSON.stringify(value),
      headers: { origin, 'sec-fetch-site': 'same-origin', 'Content-Type': 'application/json' } }));
  }
  assert.equal((await send(event, 'https://foreign.local')).status, 204);
  await send({ ...event, message: 'a'.repeat(600) });
  await send({ ...event, code: 'PRIVATE_CONTENT' });
  assert.deepEqual(records, []);
  assert.equal((await send(event)).status, 204);
  assert.deepEqual(records, [{ module: 'web.client', code: event.code, errorId, requestId: errorId }]);
});

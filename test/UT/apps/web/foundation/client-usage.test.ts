import assert from 'node:assert/strict';
import test from 'node:test';
import { createClientUsageApi } from '../../../../../apps/web/src/lib/api/modules/foundation/usage/client-usage';

test('sends a keepalive batch using the current session without attaching a claimed user', async () => {
  const events = [{ eventId: 'event', featureKey: 'version-analysis', eventKey: 'version.compare', route: '/version-analysis' }];
  const api = createClientUsageApi(async (url, init) => {
    assert.equal(String(url), '/v1/access/usage/events');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.keepalive, true);
    assert.deepEqual(JSON.parse(String(init?.body)), { events });
    return Response.json({ accepted: 1, dropped: 0 }, { status: 202 });
  });
  assert.deepEqual(await api.collect(events), { accepted: 1, dropped: 0 });
});

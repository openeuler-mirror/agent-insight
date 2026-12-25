import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFleetDrilldown } from '../../../../../apps/web/src/lib/api/modules/observation/fleet-drilldown';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('uses the same fleet period and encoded filters in drilldown queries', async () => {
  const paths: string[] = [];
  const api = createFleetDrilldown(async input => {
    paths.push(String(input));
    return Response.json({});
  });
  await api.breakdowns('team A', '1d');
  await api.reliability('team A', '1w', 'platform #1', 'agent&2');
  await api.agent('team A', '1m', 'agent&2');
  assert.deepEqual(paths, [
    '/v1/projects/team%20A/observation/fleet/breakdowns?window=1d',
    '/v1/projects/team%20A/observation/fleet/reliability?window=1w&platform=platform+%231&agent=agent%262',
    '/v1/projects/team%20A/observation/fleet/agent?window=1m&name=agent%262',
  ]);
});

test('returns the original coded metrics access error', async () => {
  const api = createFleetDrilldown(async () => Response.json(
    { code: 'FORBIDDEN', error_id: 'error', request_id: 'request', message: '无权限', retryable: false },
    { status: 403 },
  ));
  await assert.rejects(api.breakdowns('p','1d'), e => e instanceof ApiRequestError && e.details.request_id === 'request');
});

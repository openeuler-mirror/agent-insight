import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { versionTrace } from '../../../../packages/core/observation/application/observation-version-analysis';
import type { ObservedExecution } from '../../../../packages/core/observation/interfaces/observation-browser-service';

const base: ObservedExecution = {
  executionId: 'execution-1', traceId: 'a'.repeat(32), timestamp: '2026-12-15T00:00:00.000Z',
  traceStatus: 'running', status: 'unscored', ownership: 'user', isSubagent: false, anomaly: 'normal',
};

test('version Trace detail preserves every execution status', () => {
  for (const traceStatus of ['running', 'success', 'failed', 'interrupted', 'timed_out'] as const) {
    assert.equal(versionTrace({ ...base, traceStatus }).traceStatus, traceStatus);
  }
});

test('version Trace statuses stay aligned with the OpenAPI VersionTrace enum', () => {
  const contract = JSON.parse(readFileSync(
    new URL('../../../../apps/server/rest-interfaces/evaluation/evaluation-insights.openapi.json', import.meta.url), 'utf8',
  )) as { components: { schemas: { VersionTrace: { properties: { traceStatus: { enum: string[] } } } } } };
  const openApiStatuses = contract.components.schemas.VersionTrace.properties.traceStatus.enum;
  const returnedStatuses = (['running', 'success', 'failed', 'interrupted', 'timed_out'] as const)
    .map(traceStatus => versionTrace({ ...base, traceStatus }).traceStatus);
  assert.deepEqual([...new Set(returnedStatuses)].sort(), [...openApiStatuses].sort());
});

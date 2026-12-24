import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIndexedObservationBrowser } from '../../../../packages/core/observation/application/indexed-browser';
import type { ObservationTraceDetail, TraceTagService } from '../../../../packages/core/observation/interfaces/trace-service';

const context = { projectId: 'p', workspaceId: 'p', principalId: 'member', requestId: 'req' };
const timestamp = '2026-11-29T00:00:00.000Z';

function trace(prefix: string, agentName: string, framework: string): ObservationTraceDetail {
  const traceId = prefix.repeat(16);
  const status = 'success';
  return {
    traceId, id: traceId, revision: '1', spanCount: 1, name: agentName, startedAt: timestamp, timestamp, status,
    trace: { id: traceId, revision: '1', spanCount: 1, timestamp, status },
    spans: [{ traceId, spanId: prefix.repeat(8), name: agentName, startTimeUnixNano: '1795910400000000000',
      attributes: { agentName, framework } }],
    interactions: { items: [] },
  };
}

test('platform sorting groups Agents by platform and sorts each group by Agent name', async () => {
  const traces = [trace('ab', 'Zulu', 'opencode'), trace('ac', 'Alpha', 'opencode'), trace('ad', 'Gamma', 'hermes')];
  const service = createIndexedObservationBrowser({
    observation: {
      async listIndexedTraceDetails() { return { items: traces }; },
      async getTraceDetail() { throw new Error('unused'); },
      async getNativeCollaboration() { throw new Error('unused'); },
    },
    traceTags: {} as TraceTagService, readBindings: async () => new Map(),
  });
  const sorted = await service.listAgents(context, { sort: 'platformAsc' });
  assert.deepEqual(sorted.items.map(({ platform, name }) => [platform, name]),
    [['hermes', 'Gamma'], ['opencode', 'Alpha'], ['opencode', 'Zulu']]);
  const judge = trace('ba', 'Alpha', 'evaluator');
  judge.spans[0].attributes = { 'agent.name': 'Alpha', 'agent.framework': 'evaluator' };
  traces.push(judge);
  const query = { agentName: 'Alpha', limit: 10 };
  assert.equal((await service.getTraceListStatistics(context, query)).total, 2);
  const experiment = { ...query, view: 'experiment' as const };
  assert.equal((await service.getTraceListStatistics(context, experiment)).total, 1);
  assert.deepEqual((await service.listExecutions(context, experiment)).items.map(row => row.platform), ['opencode']);
  traces.push(trace('ae', 'Personal', 'jiuwen'), trace('af', 'Enterprise', 'openjiuwen'));
  for (const platform of ['openJiuwen', 'jiuwen', 'jiuwenswarm']) {
    const filtered = await service.listAgents(context, { platform, sort: 'nameAsc' });
    assert.deepEqual(filtered.items.map(row => row.name), ['Enterprise', 'Personal']);
  }
});

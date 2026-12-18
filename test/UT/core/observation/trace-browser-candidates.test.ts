import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { ClickHouseHttp } from '../../../../packages/core/foundation/storage/adapters/analytical/clickhouse/http';
import type { Statement, TransactionRunner } from '../../../../packages/core/foundation/storage/interfaces/transactional/session';
import { createClickHouseTraceBrowserIndex } from '../../../../packages/core/observation/adapters/clickhouse-browser-index';

const context = { projectId: 'p', workspaceId: 'p', principalId: 'member', requestId: 'request' };
const traceId = (value: number) => String(value).padStart(32, '0');
const candidateRows = (...timestamps: number[]) => timestamps.map((at, index) => ({
  trace_key: traceId(index + 1), edge: [-at, traceId(index + 1)],
}));
const facts = (...timestamps: number[]) => timestamps.map((at, index) => ({
  trace_key: traceId(index + 1), execution_key: traceId(index + 1), timestamp_ms: at, page_value: at,
}));

function fixture(candidateResults: readonly object[], finalResults: readonly (readonly object[])[]) {
  const receiptReads: Array<readonly string[] | undefined> = [];
  let prefilters = 0;
  let executeIndex = 0;
  const runner: TransactionRunner<WorkspaceContext> = {
    async read(_context, work) {
      return work({
        async query<P, R>(statement: Statement<'read', P, R>, parameters: P): Promise<readonly R[]> {
          if (!statement.name.startsWith('observation.browser.published')) return [];
          const { traceIds, owner } = parameters as { traceIds?: readonly string[]; owner?: string };
          assert.equal(owner, 'member');
          receiptReads.push(traceIds);
          return (traceIds ?? [traceId(1)]).map(trace_id => ({ trace_id, receipt_id: 'receipt-' + trace_id, observed_ip: null })) as unknown as readonly R[];
        },
      });
    },
    async transaction() { throw new Error('Unexpected write'); },
  };
  const clickhouse: ClickHouseHttp = {
    async execute(query, _parameters, _rows, external) {
      if (!external) {
        assert.match(query, /FROM observation_trace_summaries/);
        prefilters++;
        return candidateResults.map(row => JSON.stringify(row)).join('\n');
      }
      return (finalResults[executeIndex++] ?? []).map(row => JSON.stringify(row)).join('\n');
    },
  };
  return { index: createClickHouseTraceBrowserIndex(runner, clickhouse, ctx => ctx.principalId), receiptReads, calls: () => prefilters };
}

test('timestamp pagination reads transaction metadata only for candidates above a proven cutoff', async () => {
  const data = fixture(candidateRows(800, 700, 600, 500, 400, 300, 200), [facts(800, 700, 600)]);
  const page = await data.index.page(context, { limit: 2 });
  assert.deepEqual(page.items.map(row => row.traceId), [traceId(1), traceId(2)]);
  assert.ok(page.nextCursor);
  assert.deepEqual(data.receiptReads, [[1, 2, 3, 4, 5, 6].map(traceId)]);
  assert.equal(data.calls(), 1);
});

test('timestamp pagination falls back when a tie or a sparse visible page leaves the cutoff unresolved', async () => {
  const candidates = candidateRows(800, 700, 600, 500, 400, 300, 200);
  candidates[2] = { trace_key: traceId(8), edge: [-600, traceId(8)] };
  const tied = facts(800, 700, 200);
  tied[2] = { ...tied[2], trace_key: traceId(8), execution_key: traceId(8) };
  for (const partial of [tied, facts(800, 700)]) {
    const data = fixture(candidates, [partial, facts(800, 750, 730)]);
    const page = await data.index.page(context, { limit: 2 });
    assert.deepEqual(page.items.map(row => row.timestamp), [800, 750].map(value => new Date(value).toISOString()));
    assert.deepEqual(data.receiptReads, [[1, 2, 8, 4, 5, 6].map(traceId), undefined]);
  }
});

test('date-filtered statistics read only complete candidates, while global aggregates retain their complete scope', async () => {
  const aggregate = [{ total: '12', failed: '3', avg_ms: 15, tools: 8, tool_errors: 2 }];
  const filtered = fixture([{ trace_key: traceId(4) }, { trace_key: traceId(7) }], [aggregate]);
  assert.equal((await filtered.index.statistics(context, { limit: 2, timeFrom: 100, timeTo: 200 })).total, 12);
  assert.deepEqual(filtered.receiptReads, [[traceId(4), traceId(7)]]);
  const global = fixture([], [aggregate]);
  assert.equal((await global.index.statistics(context, { limit: 2 })).total, 12);
  assert.equal(global.calls(), 0);
  assert.deepEqual(global.receiptReads, [undefined]);
});

test('equal timestamps use execution IDs to prove a page without loading the full scope', async () => {
  const data = fixture(candidateRows(200, 200, 200, 200, 200, 200, 200), [facts(200, 200, 200)]);
  const page = await data.index.page(context, { limit: 2 });
  assert.deepEqual(page.items.map(row => row.executionId), [traceId(1), traceId(2)]);
  assert.ok(page.nextCursor);
  assert.deepEqual(data.receiptReads, [[1, 2, 3, 4, 5, 6].map(traceId)]);
});

test('unbounded text search skips speculative pagination candidates', async () => {
  const data = fixture(candidateRows(800, 700, 600, 500, 400, 300, 200), [facts(730)]);
  const page = await data.index.page(context, { query: 'narrow match', limit: 2 });
  assert.deepEqual(page.items.map(row => row.timestamp), [new Date(730).toISOString()]);
  assert.equal(data.calls(), 0);
  assert.deepEqual(data.receiptReads, [undefined]);
});

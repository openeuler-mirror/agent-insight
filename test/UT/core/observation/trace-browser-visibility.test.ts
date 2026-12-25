import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readSqlBinding } from '../../../../packages/core/foundation/storage/runtime/statements';
import { sqliteStatement } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/dialect';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { ClickHouseHttp } from '../../../../packages/core/foundation/storage/adapters/analytical/clickhouse/http';
import type { Statement, TransactionRunner } from '../../../../packages/core/foundation/storage/interfaces/transactional/session';
import type { TraceVisibilityReader } from '../../../../packages/core/observation/interfaces/internal/trace-visibility';
import type { ReadTraceExecutionIdentity } from '../../../../packages/core/observation/interfaces/observation-browser-service';
import { createClickHouseTraceBrowserIndex } from '../../../../packages/core/observation/adapters/clickhouse-browser-index';

const context: WorkspaceContext = { projectId: 'project', workspaceId: 'workspace', principalId: 'member', requestId: 'request' };
const checkpoint = { epoch: '4', generation: 'generation' };
const traceId = '00000000000000000000000000000001';
const fact = {
  trace_key: traceId, execution_key: traceId, timestamp_ms: 100, page_value: 100,
  task_key: 'task-1', trace_status: 'success', anomaly: 'normal', fault_recovered: null,
  summary_revision: 'storage-revision', visibility_trace_revision: 'projected-revision', visibility_observed_ip: '192.0.2.1',
};

function fixture(visibility: TraceVisibilityReader, owner: string | undefined, projection: 'rows'|'empty'|'unavailable' = 'rows',
  readIdentity?: ReadTraceExecutionIdentity, events?: DatabaseSync, facts = [fact]) {
  const statements: string[] = [];
  const queries: Array<{ projected: boolean; sql: string; params: Record<string, string>; tables: readonly string[];
    excluded?: readonly object[]; identities?: readonly object[] }> = [];
  const runner: TransactionRunner<WorkspaceContext> = {
    async read(_context, work) {
      return work({
        async query<P,R>(statement: Statement<'read',P,R>, input: P): Promise<readonly R[]> {
          statements.push(statement.name);
          if (statement.name === 'observation.browser.fault-events') {
            if (events) {
              const binding = readSqlBinding(statement)!;
              const params = binding.params(input).map((value, i) => [String(i + 1), Array.isArray(value) ? JSON.stringify(value) : value]);
              return events.prepare(sqliteStatement(statement.name, binding.sql)).all(Object.fromEntries(params)) as R[];
            }
            const event = { taskId: 'task-1', type: 'anomaly', anomalyKind: 'llm_thinking_loop', severity: 'low', payloadJson: '{}' };
            return [{ event_json: JSON.stringify(event) }] as unknown as R[];
          }
          return (statement.name === 'observation.browser.published'
            ? [{ trace_id: traceId, receipt_id: 'receipt', observed_ip: '192.0.2.2' }]
            : []) as unknown as R[];
        },
      });
    },
    async transaction() { throw new Error('Unexpected write'); },
  };
  const clickhouse: ClickHouseHttp = {
    async execute(sql, params, _rows, external) {
      const projected = sql.includes('observation_trace_visibility');
      queries.push({ projected, sql, params: params ?? {}, tables: Object.keys(external ?? {}), excluded: external?.excluded_executions?.rows,
        identities: external?.trace_execution_identity?.rows });
      if (projected && projection === 'unavailable') throw new Error('Projection unavailable');
      if (projected && projection === 'empty') return '';
      if (sql.includes('count() AS total')) return JSON.stringify({ total: 1, failed: 0, avg_ms: 1, tools: 0, tool_errors: 0 });
      if (sql.includes('count() AS count')) return JSON.stringify({ value: 'owner', count: 1 });
      return facts.map(row => JSON.stringify(row)).join('\n');
    },
  };
  return { index: createClickHouseTraceBrowserIndex(runner, clickhouse, () => owner, visibility, readIdentity), statements, queries };
}

const stable: TraceVisibilityReader = { async current() { return checkpoint; }, async isCurrent() { return true; } };

test('verified owner visibility serves list and aggregates from the projected revision, retaining overlays and tags', async () => {
  const data = fixture(stable, 'bound-account');
  const filter = { limit: 2, query: 'needle', tagIds: ['label'] };
  const page = await data.index.page(context, filter);
  assert.equal(page.items[0].traceRevision, 'projected-revision');
  assert.equal(page.items[0].observedIp, '192.0.2.1');
  assert.equal(page.items[0].traceStatus, 'success');
  assert.equal(page.items[0].anomaly, 'abnormal');
  assert.equal(page.items[0].faultType, 'llm_thinking_loop');
  assert.equal((await data.index.statistics(context, filter)).total, 1);
  assert.deepEqual(await data.index.facetValues(context, filter, 'agentName'), [{ value: 'owner', count: 1 }]);
  assert.equal(data.queries.length, 3);
  for (const query of data.queries) {
    assert.equal(query.projected, true);
    assert.deepEqual(query.tables, ['overlays', 'qualified_tags', 'ras_faults', 'trace_execution_identity']);
    assert.equal(query.params.visibility_owner, 'bound-account');
    assert.equal(query.params.visibility_generation, checkpoint.generation);
  }
  assert.deepEqual([...new Set(data.statements)], ['observation.browser.overlays','observation.browser.tags','observation.browser.fault-events']);
});

test('agent filtering uses the identity of the experiment that produced the Trace', async () => {
  const agentId = 'jiuwen-ee-' + 'a'.repeat(32);
  const data = fixture(stable, 'member', 'rows', async (scope, ids) => {
    assert.equal(scope.principalId, context.principalId);
    assert.deepEqual(ids, [traceId]);
    return [{ traceId, agentId, agentLabel: 'Workspace Check', input: 'Reply OK' }];
  });
  await data.index.page(context, { limit: 2, view: 'experiment', traceIds: [traceId], agentNames: [agentId], agentHarnesses: ['openjiuwen'] });
  const [query] = data.queries;
  assert.match(query.sql, /ifNull\(framework,''\).*!= 'evaluator'.*ifNull\(platform,''\).*!= 'evaluator'/);
  assert.match(query.sql, /coalesce\(identity.agent_id,s.agent_name\) AS agent_name/);
  assert.match(query.sql, /s.execution_key=identity.trace_id/);
  assert.deepEqual(query.identities, [{ trace_id: traceId, agent_id: agentId, agent_label: 'Workspace Check', input_text: 'Reply OK' }]);
});

test('project viewers select the merged revision without supplying an owner', async () => {
  const data = fixture(stable, undefined);
  await data.index.page(context, { limit: 2, query: 'needle' });
  assert.equal(data.queries[0].projected, true);
  assert.match(data.queries[0].sql, /project_revision/);
  assert.equal(data.queries[0].params.visibility_owner, undefined);
});

test('visibility changes while reading, or projection errors, fall back to the exact transactional scope', async () => {
  for (const [visibility, projection] of [
    [{ ...stable, async isCurrent() { return false; } }, 'rows'],
    [stable, 'unavailable'],
  ] as const) {
    const data = fixture(visibility, 'member', projection);
    const page = await data.index.page(context, { limit: 2, query: 'needle' });
    assert.deepEqual(data.queries.map(query => query.projected), [true, false]);
    assert.ok(data.statements.includes('observation.browser.published'));
    assert.equal(page.items[0].observedIp, '192.0.2.2');
    assert.notEqual(page.items[0].traceRevision, 'projected-revision');
  }
});

test('a missing visibility checkpoint uses the exact scope directly', async () => {
  const data = fixture({ ...stable, async current() { return undefined; } }, 'member');
  const summary = await data.index.statistics(context, { limit: 2 });
  assert.equal(summary.total, 1);
  assert.deepEqual(data.queries.map(query => query.projected), [false]);
  assert.ok(data.statements.includes('observation.browser.published'));
});


test('an empty projection result is only returned when the checkpoint still matches', async () => {
  for (const valid of [true, false]) {
    const data = fixture({ ...stable, async isCurrent() { return valid; } }, 'member', 'empty');
    const page = await data.index.page(context, { limit: 2, query: 'needle' });
    assert.equal(page.items.length, valid ? 0 : 1);
    assert.deepEqual(data.queries.map(query => query.projected), valid ? [true] : [true, false]);
    assert.equal(data.statements.includes('observation.browser.published'), !valid);
  }
});


test('execution exclusion is applied before page limits and totals in projected and fallback SQL', async () => {
  for (const projection of ['rows', 'unavailable'] as const) {
    const data = fixture(stable, 'member', projection);
    const excludeExecutionIds = ['another-execution', 'trace:subagent'];
    const query = { limit: 10, page: 2, query: 'needle', excludeExecutionIds };
    await data.index.page(context, query);
    await data.index.statistics(context, query);
    for (const call of data.queries) {
      assert.match(call.sql, /execution_key NOT IN \(SELECT execution_id FROM excluded_executions\)/);
      assert.deepEqual(call.excluded, excludeExecutionIds.map(execution_id => ({ execution_id })));
      assert.ok(!Object.values(call.params).some(value => value.includes('another-execution')), 'Large membership sets belong in POST external tables, not URL parameters');
      if (call.sql.includes('LIMIT 11')) assert.ok(call.sql.indexOf('excluded_executions)') < call.sql.indexOf('LIMIT 11'));
    }
  }
});


test('persisted execution sets filter before pagination and count with an account-scoped revision',async()=>{
  for(const projection of ['rows','unavailable'] as const) {
    const data=fixture(stable,'bound-account',projection);
    const query={limit:10,page:2,excludeExecutionSets:{keys:['fixture-set'],revision:'42'}};
    await data.index.page(context,query);await data.index.statistics(context,query,false);
    const selections=data.queries.filter(call=>call.sql.includes("FROM facts"));
    assert.ok(selections.length>=2);
    for(const call of selections) {
      assert.match(call.sql,/FROM observation_execution_filter_sets/);
      assert.match(call.sql,/GROUP BY set_key,member_id HAVING argMax\(present,revision\)=1/);
      assert.equal(call.params.set_revision,'42');
      assert.ok(Object.values(call.params).includes(context.workspaceId));
      assert.ok(Object.values(call.params).includes(context.principalId));
      assert.equal(call.excluded,undefined);
    }
  }
});

test('a busy task cannot block the Trace list or bury older faults and recovery results', async t => {
  const events = new DatabaseSync(':memory:');
  t.after(() => events.close());
  events.exec(`CREATE TABLE observation_ras_events (
    project_id TEXT, workspace_id TEXT, principal_id TEXT, task_id TEXT, delivery_id TEXT, event_at TEXT, event_json TEXT,
    PRIMARY KEY(project_id,workspace_id,task_id,delivery_id));
    WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<20001)
    INSERT INTO observation_ras_events SELECT 'project','workspace','bound-account','task-1','obs-'||n,'2026-12-02',
      json_object('taskId','task-1','deliveryId','obs-'||n,'type','observation','payloadJson','{}') FROM ids`);
  const data = fixture(stable, 'bound-account', 'rows', undefined, events);
  const current = async () => (await data.index.page(context, { limit: 1 })).items[0];
  assert.equal((await current()).anomaly, 'normal');
  const insert = events.prepare("INSERT INTO observation_ras_events VALUES ('project','workspace',?,'task-1',?,?,?)");
  function add(deliveryId: string, type: string, attributes: object, day = 1, owner = 'bound-account') {
    const ts = new Date(Date.UTC(2026, 10, day)).toISOString();
    insert.run(owner, deliveryId, ts, JSON.stringify({ taskId: 'task-1', deliveryId, ts, type, payloadJson: '{}', ...attributes }));
  }
  add('a', 'anomaly', { anomalyKind: 'first', severity: 'critical' });
  for (let i = 0; i < 1100; i++) add('b-' + i, 'action_result', { actionTypes: 'notify_user', payloadJson: '{"ok":false}' });
  add('c', 'anomaly', { anomalyKind: 'latest', severity: 'low' }, 2);
  add('d', 'action_result', { actionTypes: 'retry', payloadJson: '{"ok":true}' });
  add('e', 'action_result', { actionTypes: 'retry', payloadJson: '{"ok":false}' }, 3, 'other');
  const row = await current();
  assert.equal(row.faultType, 'latest');
  assert.equal(row.faultSeverity, 'critical');
  assert.equal(row.faultRecovered, true);
  add('z', 'action_result', { actionTypes: 'retry', payloadJson: '{"ok":false}' }, 4);
  assert.equal((await current()).faultRecovered, false);

  // Split the same observations over two visible tasks. Results must not leak across task IDs.
  events.exec(`UPDATE observation_ras_events SET task_id='task-2', event_json=json_set(event_json, '$.taskId', 'task-2')
    WHERE delivery_id LIKE 'obs-%' AND CAST(substr(delivery_id,5) AS INTEGER)>10000`);
  const otherId = traceId.replace(/1$/, '2');
  const other = { ...fact, trace_key: otherId, execution_key: otherId, task_key: 'task-2' };
  const both = fixture(stable, 'bound-account', 'rows', undefined, events, [fact, other]);
  const page = await both.index.page(context, { limit: 2 });
  assert.deepEqual(page.items.map(row => [row.taskId, row.anomaly, row.faultRecovered]),
    [['task-1', 'abnormal', false], ['task-2', 'normal', undefined]]);
});

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { createTraceSummaryProjection } from '../../../../packages/core/observation/adapters/clickhouse-trace-summaries';
import { traceRevision } from '../../../../packages/core/observation/application/trace-revision';
import { groupedSummaryViews, summaryVersions } from '../../../../packages/core/observation/adapters/trace-summary-versions';

test('summary publication keeps owner-specific receipt revisions separate', () => {
  const receipts = [
    { trace_id: 'first', receipt_id: 'a1', principal_id: 'alice' },
    { trace_id: 'first', receipt_id: 'b1', principal_id: 'bob' },
    { trace_id: 'first', receipt_id: 'a2', principal_id: 'alice' },
    { trace_id: 'second', receipt_id: 'a3', principal_id: 'alice' },
  ];
  const views = groupedSummaryViews(receipts);
  assert.deepEqual(views.map(view => view.map(row => row.receipt_id)), [
    ['a1', 'b1', 'a2', 'a3'], ['a1', 'a2'], ['b1'],
  ]);
  const current = views.flatMap(view => summaryVersions(view, []));
  assert.equal(new Set(current.filter(row => row.trace_id === 'first').map(row => row.summary_revision)).size, 3);
  assert.notEqual(current[0].summary_revision, traceRevision(['a1', 'b1', 'a2'], []));
  const deletions = [{ trace_id: 'first', span_id: 'b' }, { trace_id: 'first', span_id: 'a' }];
  assert.deepEqual(summaryVersions(receipts, deletions), summaryVersions(receipts, deletions.toReversed()));
  assert.notEqual(summaryVersions(receipts, deletions)[0].summary_revision, current[0].summary_revision);
  assert.equal(summaryVersions(receipts, deletions)[1].summary_revision, current[1].summary_revision);
});

test('backfill checks obsolete executions only for Jiuwen subagents and possible standalone transport summaries', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'summary-backfill-'));
  const path = join(directory, 'history.sqlite');
  const schema = readSchemaPlan(resolve(__dirname, '../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(path, schema);
  const runner = createSqliteRunner(path, schema);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const db = new DatabaseSync(path);
  const ids = Array.from({ length: 130 }, (_, i) => i.toString(16).padStart(32, '0'));
  try {
    db.exec(`INSERT INTO observation_batches
      (receipt_id,project_id,principal_id,source,receipt_key,content_digest,artifact_ref,raw_bytes,state)
      VALUES ('receipt','default','owner','otlp','key','digest','{}',1,'indexed')`);
    const link = db.prepare("INSERT INTO observation_trace_batches(project_id,trace_id,receipt_id) VALUES('default',?,'receipt')");
    for (const id of ids) link.run(id);
  } finally { db.close(); }
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'backfill' };
  for (const candidates of [[], ids.filter((_, index) => index % 2 === 0)]) {
    const checked: string[] = [];
    const published: string[] = [];
    let lookups = 0;
    const projection = createTraceSummaryProjection(runner, { async execute(sql, args = {}, _rows, tables) {
      if (sql.startsWith('SELECT DISTINCT trace_key')) {
        assert.match(sql, /is_subagent OR empty\(task_key\)/);
        lookups++;
        return candidates.filter(id => id > args.after).slice(0, 64).map(trace_key => JSON.stringify({ trace_key })).join('\n');
      }
      const traces = (tables!.published.rows as { trace_id: string }[]).map(row => row.trace_id);
      if (sql.startsWith('INSERT INTO observation_trace_summaries')) published.push(...traces);
      else {
        assert.match(sql, /NOT IN \(SELECT trace_key,execution_key FROM facts\)/);
        checked.push(...traces);
      }
      return '';
    } });
    await projection.backfill(context);
    assert.deepEqual(published, ids);
    assert.deepEqual(checked, candidates);
    assert.equal(lookups, candidates.length ? 2 : 1);
  }
});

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
import { executionFactsSql } from '../../../../packages/core/observation/adapters/clickhouse-browser-facts';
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

test('summary SQL uses ClickHouse 24.8 array functions and Float64 count fallbacks', () => {
  for (const includeSubagents of [false, true]) {
    const query = executionFactsSql(includeSubagents);
    assert.equal(query.includes('indexOfAssumeSorted('), false, 'indexOfAssumeSorted requires ClickHouse 24.12');
    assert.ok(query.includes('arrayEnumerateDense('), 'batch parent lookups must avoid copying all keys for each span');
    assert.ok(query.includes('arrayReduceInRanges('), 'pointer jumps must avoid copying the index array for each span');
    assert.equal(query.includes('arrayMap(i -> indices[i]'), false);
    for (const spans of ['tool_spans', 'language_spans']) {
      assert.ok(query.includes(`toFloat64(length(${spans}))`), `expected a Float64 fallback for ${spans}`);
    }
  }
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
  const subagents = ids.filter((_, index) => index % 2 === 0);
  for (const [version, candidates, lookup, legacyAnalyzer] of [
    ['24.8.14.39', subagents, 'indexOf', true],
    ['24.11.1', [], 'indexOf', false],
    ['24.12.1', [], 'indexOfAssumeSorted', false],
    ['26.8.1.2041', subagents, 'indexOfAssumeSorted', false],
  ] as const) {
    const checked: string[] = [];
    const published: string[] = [];
    let lookups = 0;
    let versionChecks = 0;
    const projection = createTraceSummaryProjection(runner, { async execute(sql, args = {}, _rows, tables) {
      if (sql === 'SELECT version()') {
        versionChecks++;
        return version + '\n';
      }
      if (sql.startsWith('SELECT DISTINCT trace_key')) {
        assert.match(sql, /is_subagent OR empty\(task_key\)/);
        lookups++;
        return candidates.filter(id => id > args.after).slice(0, 64).map(trace_key => JSON.stringify({ trace_key })).join('\n');
      }
      const traces = (tables!.published.rows as { trace_id: string }[]).map(row => row.trace_id);
      if (sql.startsWith('SELECT latest AS span')) {
        if (!traces.includes(ids[0])) return '';
        return JSON.stringify({ span: JSON.stringify({ traceId: ids[0], spanId: '1'.repeat(16), name: 'Model', attributes: {
          'langfuse.observation.type': 'generation', 'langfuse.observation.model.name': 'fixture-model',
          'langfuse.observation.input': '{"messages":[{"role":"user","content":"hello"}]}',
          'langfuse.observation.usage_details': '{"input":10,"input_cache_read":5,"output":3,"total":18}',
        } }) });
      }
      if (traces.includes(ids[0])) {
        const normalized = tables!.langfuse_summary_attributes.rows as { trace_key: string; span_key: string; attributes_json: string }[];
        assert.equal(normalized.length, 1);
        const attributes = JSON.parse(normalized[0].attributes_json);
        assert.equal(normalized[0].trace_key, ids[0]);
        assert.equal(attributes['gen_ai.operation.name'], 'chat');
        assert.equal(attributes['gen_ai.usage.input_tokens'], 15);
        assert.equal(attributes['gen_ai.usage.total_tokens'], 18);
        assert.equal(attributes.input, '{"messages":[{"role":"user","content":"hello"}]}');
      }
      assert.ok(sql.includes(lookup + '(span_keys,'), version);
      assert.equal(sql.includes('SETTINGS enable_analyzer=0'), legacyAnalyzer, version);
      if (sql.startsWith('INSERT INTO observation_trace_summaries')) published.push(...traces);
      else {
        assert.match(sql, /NOT IN \(SELECT trace_key,execution_key FROM facts\)/);
        checked.push(...traces);
      }
      return '';
    } });
    await projection.backfill(context);
    assert.equal(versionChecks, 1);
    assert.deepEqual(published, ids);
    assert.deepEqual(checked, candidates);
    assert.equal(lookups, candidates.length ? 2 : 1);
  }
});

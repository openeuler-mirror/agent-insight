import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';


test('AutoGen root failure agrees with stored list counts and status filters', async context => {
  const { createIsolatedDatabase } = await import('./helpers/isolated-database');
  const database = createIsolatedDatabase();
  const { normalizeOtlpTraces } = await import('@/lib/ingest/otel/normalize');
  const { aggregateOtelTraceEvents } = await import('@/lib/ingest/otel/aggregate');
  const { getTraceLifecycle } = await import('@/lib/observe/trace-lifecycle');
  const { prismaRaw } = await import('@/lib/storage/prisma');
  const { aggregateExecutionList, selectExecutionListIds } = await import('@/lib/storage/execution-list-sql');
  const { saveExecutionRecord } = await import('@/lib/storage/data-service');
  context.after(async () => { await prismaRaw.$disconnect(); database.dispose(); });
  const events = normalizeOtlpTraces(JSON.parse(fs.readFileSync('test/fixtures/autogen/075.json', 'utf8')))
    .map(e => e.kind === 'llm' ? { ...e, latencyMs: 1250 } : e);
  const roots = ['normal', 'failure'].map(name => ({ id: 'autogen-smoke-' + name,
    events: events.filter(e => e.sessionId === 'autogen-smoke-' + name) }));
  const failed = roots[0].events.map(e => ({ ...e, sessionId: 'autogen-root-failed',
    attributes: { ...Object.fromEntries(Object.entries(e.attributes).map(([key, value]) => [key,
      typeof value === 'string' && key.startsWith('autogen.agent.')
        ? value.replaceAll('autogen-smoke-normal', 'autogen-root-failed') : value])),
      ...(e.kind === 'chain' ? { 'agent.insight.status': 'failed' } : {}) } }));
  roots.push({ id: 'autogen-root-failed', events: failed });
  for (const sample of roots) {
    const record = aggregateOtelTraceEvents(sample.id, sample.events)!;
    assert.ok(record);
    const saved = await saveExecutionRecord({ ...record, user: 'autogen-storage' });
    assert.equal(saved.success, true);
    const stored = await prismaRaw.execution.findUniqueOrThrow({ where: { id: sample.id } });
    assert.equal(stored.executionStatus, record.executionStatus);
    assert.equal(stored.agentName, record.agentName);
    assert.equal(stored.finalResult, record.final_result);
    assert.equal(Number(stored.tokens), record.tokens);
    assert.equal(stored.llmCallCount, 2);
    assert.equal(stored.toolCallCount, 1);
    const callStats = JSON.parse(stored.callStats!);
    const models = Object.values(callStats.llm) as { n: number; unkN: number; sumMs: number }[];
    assert.equal(models.reduce((sum, m) => sum + m.n, 0), 2);
    assert.equal(models.reduce((sum, m) => sum + m.unkN, 0), 0);
    assert.equal(models.reduce((sum, m) => sum + m.sumMs, 0), 2500);
    assert.equal((Object.values(callStats.tool) as { n: number }[]).reduce((sum, t) => sum + t.n, 0), 1);
    assert.equal(callStats.tool.task, undefined);
    const session = await prismaRaw.session.findUniqueOrThrow({ where: { taskId: sample.id } });
    assert.deepEqual(JSON.parse(session.interactions!), JSON.parse(JSON.stringify(record.interactions)));
    const children = await prismaRaw.execution.findMany({ where: { parentExecutionId: sample.id, isSubagent: true } });
    assert.equal(children.length, 2);
    assert.deepEqual(children.map(child => child.subagentName).sort(), ['researcher', 'reviewer']);
    assert.equal(getTraceLifecycle(record.trace_completed_at, record).traceStatus,
      sample.id === 'autogen-root-failed' ? 'failed' : 'success');
  }
  const where = { user: 'autogen-storage', framework: 'autogen', isSubagent: false };
  const stats = await aggregateExecutionList(where);
  assert.equal(stats.total, 3);
  assert.equal(stats.failedCount, 1);
  const ids = await selectExecutionListIds(where, { status: 'failed', anomaly: 'all', page: 1, pageSize: 10,
    sortKey: 'timestamp', sortDir: 'desc' });
  assert.deepEqual(ids, ['autogen-root-failed']);

  const skillEvents = JSON.parse(JSON.stringify(roots[0].events)
    .replaceAll('autogen-smoke-normal', 'autogen-skill-storage')
    .replaceAll('lookup', 'load_skill')
    .replaceAll('query', 'name'));
  const skillRecord = aggregateOtelTraceEvents('autogen-skill-storage', skillEvents)!;
  assert.equal((await saveExecutionRecord({ ...skillRecord, user: 'autogen-storage' })).success, true);
  const skillRoot = await prismaRaw.execution.findUniqueOrThrow({ where: { id: skillRecord.task_id } });
  assert.equal(skillRoot.invokedSkills, null, 'child Skill must not become a root-owned Skill');
  const skillChildren = await prismaRaw.execution.findMany({ where: { parentExecutionId: skillRecord.task_id } });
  const researcher = skillChildren.find(child => child.subagentName === 'researcher')!;
  const reviewer = skillChildren.find(child => child.subagentName === 'reviewer')!;
  assert.ok(JSON.parse(researcher.invokedSkills!).some((skill: { name: string }) => skill.name === 'Trace'));
  assert.equal(reviewer.invokedSkills, null);

  const lifecycleEvents = normalizeOtlpTraces(JSON.parse(fs.readFileSync('test/fixtures/autogen/cancellation-0.7.5.json', 'utf8')));
  for (const id of new Set(lifecycleEvents.filter(e => e.framework === 'autogen').map(e => e.sessionId))) {
    const record = aggregateOtelTraceEvents(id, lifecycleEvents)!;
    assert.equal((await saveExecutionRecord({ ...record, user: 'lifecycle-test' })).success, true);
    const stored = await prismaRaw.execution.findUniqueOrThrow({ where: { id } });
    const expected = id.includes('success') ? 'completed' : id.includes('failure') ? 'failed' : 'interrupted';
    assert.equal(stored.executionStatus, expected, id);
    assert.equal(getTraceLifecycle(record.trace_completed_at, stored).traceStatus,
      expected === 'completed' ? 'success' : expected, id);
  }
});

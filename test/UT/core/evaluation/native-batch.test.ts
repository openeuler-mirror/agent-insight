import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import { createRecordedBatch } from '../../../../packages/core/evaluation/application/recorded-batch';
import type {
  BatchWork, RecordedBatchRepository, RecordedBatchSnapshot, RunReceipt,
} from '../../../../packages/core/evaluation/interfaces/internal/recorded-batch';
import { createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';

test('runs the pinned dataset case and grades its saved output without re-executing', async t => {
  const context = { projectId: 'project', workspaceId: 'workspace', principalId: 'owner', requestId: 'test' };
  const directory = await mkdtemp(join(tmpdir(), 'evaluation-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const datasetRef = { id: 'orders', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
  const date = new Date(0).toISOString();
  let datasetReads = 0;
  let executions = 0;
  let snapshot: RecordedBatchSnapshot | undefined;
  let work: BatchWork | undefined;
  const replay: RecordedBatchRepository['findCreate'] = async () => snapshot?.task;
  const receipts = new Map<string, RunReceipt>();
  const records: RecordedBatchRepository = {
    findCreate: replay,
    async create(_context, task, _key, _digest, rows) {
      snapshot = { task, rows };
      return task;
    },
    async list() { return snapshot ? [snapshot] : []; },
    async read() { return snapshot; },
    async rename() { return snapshot; },
    async command(_context, _id, key, _digest, command) {
      const previous = receipts.get(key);
      if (previous) return previous;
      assert.ok(snapshot);
      assert.ok('selection' in command);
      const saved = snapshot.rows[0];
      work = command.selection.action === 'retry-evaluate'
        ? { kind: 'evaluate', items: [{ source: saved.source, execution: saved.execution }] }
        : { kind: 'execute', items: [{ source: saved.source }] };
      snapshot = { ...snapshot, task: { ...snapshot.task,
        activeRun: { id: command.runId, state: work.kind === 'execute' ? 'running' : 'evaluating' } }, work };
      const receipt = { id: command.runId, state: 'queued' as const };
      receipts.set(key, receipt);
      return receipt;
    },
    async cancelOwned() { return { abortedBatchRuns: 0, resetCases: 0 }; },
    async claim() {
      if (!snapshot?.task.activeRun || !work) return;
      return { ownerId: context.principalId, batchId: snapshot.task.id, runId: snapshot.task.activeRun.id, config: snapshot.task.config, work };
    },
    async renew() { return true; },
    async saveProgress(_context, _job, _token, remaining, row) {
      assert.ok(snapshot);
      work = remaining.items.length ? remaining : undefined;
      snapshot = { ...snapshot, task: { ...snapshot.task, activeRun: work ? snapshot.task.activeRun : null },
        rows: row ? [row] : snapshot.rows, work };
      return true;
    },
  };
  const batch = createRecordedBatch({
    records,
    async readTrace() { throw new Error('Scoring should use the persisted Agent output.'); },
    datasets: { async get() {
      datasetReads++;
      return { ...datasetRef, name: 'Orders', description: '', targetAgent: '', targetSkill: '', tags: [], datasetKind: 'ideal_output',
        caseCount: 1, createdAt: date, updatedAt: date, fields: [],
        cases: [{ id: 'order', input: 'Where is my order?', expectedOutput: 'Shipped', evaluationFocus: '', tags: [], trajectory: '', values: {} }] };
    } },
    runtimes: [{ key: 'actual-agent', version: '1', async executeCase(_context, input) {
      executions++;
      assert.equal(input.prompt, 'Where is my order?');
      return { text: 'Shipped', artifacts: [] };
    } }],
    async freezeTrace() { throw new Error('Result-only metric should not freeze the trace'); },
    async readFrozenSpans() { throw new Error('Result-only metric should not read the trace'); },
    artifacts: createFilesystemArtifactStore(directory),
    registry: createBuiltinEvaluatorRegistry(),
    reporter: createErrorReporter({ log() {} }),
  });
  const config = { sourceMode: 'dataset' as const, dataset: datasetRef, executionTarget: 'actual-agent', autoEval: false,
    evaluators: [{ key: 'preset-text-exact-match', version: '1.0.0' }] };
  const task = await batch.create(context, 'manual', config, 'batch-create');
  assert.deepEqual(await batch.create(context, 'manual', config, 'batch-create'), task);
  assert.equal(datasetReads, 1);
  assert.equal((await batch.read(context, task.id)).rows[0].status, 'pending');
  await batch.run(context, task.id, { action: 'start', caseIds: ['order'] }, 'batch-start');
  assert.equal((await batch.read(context, task.id)).rows[0].status, 'running');
  assert.equal(await batch.workOnce(context), true);
  assert.equal((await batch.read(context, task.id)).rows[0].status, 'executed');
  await batch.run(context, task.id, { action: 'retry-evaluate', caseIds: ['order'] }, 'batch-grade');
  assert.equal(await batch.workOnce(context), true);
  const [row] = (await batch.read(context, task.id)).rows;
  assert.deepEqual(row, { id: 'order', input: 'Where is my order?', status: 'pass', score: 100, canEvaluate: true });
  assert.equal(executions, 1);
});

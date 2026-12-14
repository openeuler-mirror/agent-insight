import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';
import type { AnalyticalStore, TransactionalStore } from '../../../../packages/core/foundation/storage';
import { createObservation } from '../../../../packages/core/observation/application/observation';
import type { BatchRow, ObservationOperations } from '../../../../packages/core/observation/interfaces/internal/storage-operations';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { createStoredObservationFramework } from '../../../../packages/core/observation/application/stored-framework-intake';
import type {
  FrameworkIntakeLedger, FrameworkSessionState,
} from '../../../../packages/core/observation/interfaces/internal/framework-intake';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';

test('reuses a stored session and emits a completion when a snapshot finishes', async () => {
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'test' };
  let stored: FrameworkSessionState | undefined;
  const observations = new Map<string, ReturnType<typeof parseOtlp>>();
  const ledger: FrameworkIntakeLedger = {
    async register(_context, _identity, action) { return stored = action(stored); },
    async read() { return stored; },
    async recordSupplements() { return { stored: 0, truncated: 0 }; },
    async supplements() { return []; },
  };
  const create = () => createStoredObservationFramework(ledger, {
    async acceptSpans(_context, spans, namespace) {
      assert.equal(namespace, 'framework');
      const key = spans.map(span => span.spanId).join(':');
      const old = observations.get(key);
      if (old) assert.deepEqual(spans, old);
      else observations.set(key, [...spans]);
      return { receiptId: 'receipt', state: 'accepted', sha256: 'fixture' };
    },
  }, () => 1000);
  const initial = { taskId: 'task', framework: 'opencode', interactions: [{ role: 'user', content: 'Start' }], completed: false };
  const metadata = { captureUsername: 'signed-reporter' };
  const upload = await create().uploadInteractions(context, initial, metadata);
  const finish = await create().uploadInteractions(context, { ...initial, completed: true }, metadata);
  const replay = await create().uploadInteractions(context, initial, metadata);
  assert.equal(upload.upload_id, replay.upload_id);
  assert.equal(upload.in_progress, true);
  assert.equal(replay.in_progress, false);
  assert.equal(finish.in_progress, false);
  assert.equal(observations.size, 2);
  const [first, completion] = [...observations.values()];
  assert.equal(first[0].attributes['task.id'], 'task');
  assert.equal(first[0].attributes.traceUser, 'signed-reporter');
  assert.equal(first[1].attributes.content, 'Start');
  assert.equal(completion[0].parentSpanId, first[0].spanId);
  assert.equal(completion[0].attributes['agent_insight.framework.completed'], true);
});

test('canonical framework acceptance preserves the existing OTLP archive key and worker projection', async t => {
  const context = { projectId: 'p', workspaceId: 'p', principalId: 'owner', requestId: 'test' };
  const base = await mkdtemp(join(tmpdir(), 'observation-canonical-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const artifacts = createFilesystemArtifactStore(base);
  const logger = { log() {} };
  let stored: BatchRow | undefined;
  let projection: readonly ObservationSpan[] | undefined;
  const transactional = {
    async transaction(operation, _context, input) {
      if (operation === 'observation.accept') {
        const digest = input.raw.digest.slice(7);
        assert.equal(input.key, 'framework:' + digest);
        return stored ??= { receipt_id: input.receiptId, state: 'accepted', source: input.source,
          content_digest: digest, artifact_ref: JSON.stringify(input.raw), sequence_id: '1', attempts: 0, error_id: null, lease_token: null };
      }
      if (operation === 'observation.claim') return stored;
      assert.equal(operation, 'observation.finish');
      assert.equal(input.errorId, undefined);
      return true;
    },
    async read(operation) {
      if (operation === 'observation.receipt') return stored;
      if (operation === 'observation.deleted-receipt') return false;
      assert.equal(operation, 'observation.deletion-masks');
      return [];
    },
  } as TransactionalStore<ObservationOperations>;
  const analytical = {
    async append(operation, _context, input) {
      assert.equal(operation, 'observation.project-spans');
      projection = input.spans;
    },
  } as Pick<AnalyticalStore<ObservationOperations>, 'append' | 'query'>;
  const service = createObservation(transactional, analytical, artifacts, createErrorReporter(logger), logger, 'test', 500);
  const wire = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), name: 'Framework work', startTimeUnixNano: '1000',
    attributes: [
      { key: 'agent_insight.framework.intake', value: { boolValue: true } },
      { key: 'agent_insight.source', value: { stringValue: 'framework_upload' } },
      { key: 'agent.framework', value: { stringValue: 'opencode' } },
      { key: 'interaction', value: { kvlistValue: { values: [{ key: 'result', value: { arrayValue: { values: [
        { boolValue: true }, { doubleValue: 3 }, {},
      ] } } }] } } },
    ] };
  const packet = { resourceSpans: [{ scopeSpans: [{ spans: [wire] }] }] };
  const legacyBytes = Buffer.from(JSON.stringify(packet, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value));
  const digest = createHash('sha256').update(legacyBytes).digest('hex');
  const expected = parseOtlp(packet);

  assert.equal(typeof service.acceptOtlpExport, 'function');
  for (const emptyPacket of [{}, { resourceSpans: [] }, { resourceSpans: [{}, { scopeSpans: [{ spans: [] }] }] }]) {
    const bytes = Buffer.from(JSON.stringify(emptyPacket));
    assert.equal(await service.acceptOtlpExport(context, bytes), undefined);
    await assert.rejects(service.acceptOtlp(context, bytes), (error: { definition?: { code?: string } }) => error.definition?.code === 'TRACE_INVALID_OTLP');
  }
  assert.equal(stored, undefined);
  await assert.rejects(service.acceptOtlpExport(context, Buffer.from('{"resourceSpans":{}}')), (error: { definition?: { code?: string } }) => error.definition?.code === 'TRACE_INVALID_OTLP');

  const normalized = [{ ...expected[0], attributes: {
    'agent_insight.framework.intake': true, 'agent_insight.source': 'framework_upload', 'agent.framework': 'opencode',
    interaction: { result: [true, 3, null] },
  } }];
  const receipt = await service.acceptSpans(context, normalized, 'framework');
  assert.equal(receipt.sha256, digest);
  assert.deepEqual(await service.getRaw(context, receipt.receiptId), legacyBytes);
  assert.deepEqual(await service.acceptOtlp(context, legacyBytes, 'framework:' + digest), receipt);
  assert.equal(await service.workOnce(context), true);
  assert.deepEqual(projection, expected);
});

test('OpenCode snapshots index real model calls, deduplicate tool evidence and connect the exact child session', async () => {
  const { parseFrameworkUpload } = await import('../../../../packages/core/observation/validation/observation-framework-input');
  const { buildNativeCollaboration } = await import('../../../../packages/core/observation/application/native-collaboration');
  const { indexedExecutions } = await import('../../../../packages/core/observation/application/indexed-observation');
  type State = FrameworkSessionState;
  let state: State | undefined;
  const store = new Map<string, ObservationSpan>();
  const intake = createStoredObservationFramework({
    async register(_context, _key, next) { return state = next(state); },
    async read() { return state; },
    async recordSupplements() { return { stored: 0, truncated: 0 }; },
    async supplements() { return []; },
  }, {
    async acceptSpans(_context, spans) {
      for (const span of spans) store.set(span.spanId, span);
      return { receiptId: 'receipt', sha256: 'fixture', state: 'accepted' };
    },
  }, () => 1000);
  const context = { projectId: 'p', workspaceId: 'p', principalId: 'owner', requestId: 'test' };
  const child = 'ses_verifier';
  const callOutput = `<subagent sessionID="${child}" state="completed">\nVerified\n</subagent>`;
  const call = { id: 'call_spawn', type: 'function', function: { name: 'task', arguments: '{"prompt":"Verify"}' },
    state: 'completed', output: callOutput, timing: { started_at: 1101, completed_at: 1112 } };
  const upload = parseFrameworkUpload({ framework: 'opencode', task_id: 'ses_root', timestamp: 1199, query: 'Read the file',
    interactions: [
      { role: 'user', content: 'Read the file', timestamp: 1000 },
      { role: 'assistant', messageID: 'msg_parent', modelID: 'gpt', providerID: 'provider',
        timestamp: 1100, timeInfo: { created: 1100, completed: 1101 },
        usage: { input: 10, output: 5, total: 15 },
        tool_calls: [call], parts: [{ id: 'part_spawn', type: 'tool', callID: 'call_spawn', tool: 'task',
          state: { status: 'completed', output: callOutput } }] },
      { role: 'opencode', subagent_session_id: child, subagent_name: 'verifier', content: 'Verify file', timestamp: 1103 },
      { role: 'subagent', subagent_session_id: child, subagent_name: 'verifier', messageID: 'msg_child',
        modelID: 'gpt', content: 'Verified', timestamp: 1109, usage: { input: 5, output: 5, total: 10 },
        tool_calls: [{ id: 'shared-id', function: { name: 'read', arguments: '{"path":"order.txt"}' },
          state: 'error', output: 'missing file' }] },
    ],
    final_result: 'Verified', opencode_cli_completed: true,
  });
  const result = await intake.uploadInteractions(context, upload);
  await intake.uploadInteractions(context, upload);
  const spans = [...store.values()];
  const root = spans.find(span => !span.parentSpanId)!;
  const details = { traceId: result.upload_id, rootSpanId: root.spanId, spans };
  const childSpan = spans.find(span => span.attributes.subagentSessionId === child)!;
  const dispatch = spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'call_spawn')!;
  assert.equal(childSpan.parentSpanId, dispatch.spanId);
  assert.equal(dispatch.attributes['gen_ai.tool.call.result'], callOutput);
  const graph = buildNativeCollaboration(details, 0, 20);
  assert.deepEqual(graph.automaticEvents.map(edge => [edge.fromSessionId, edge.toSessionId]), [[root.spanId, childSpan.spanId]]);
  const rows = indexedExecutions(details);
  assert.equal(rows[0]?.llmCalls, 2);
  assert.equal(rows[0]?.tokens, 25);
  assert.equal(rows[0]?.toolCallCount, 2);
  assert.equal(rows[0]?.toolCallErrorCount, 1);
  assert.equal(rows.find(row => row.isSubagent)?.agentName, 'verifier');
  assert.equal(rows.find(row => row.isSubagent)?.llmCalls, 1);
  assert.equal(rows.find(row => row.isSubagent)?.toolCallCount, 1);
});

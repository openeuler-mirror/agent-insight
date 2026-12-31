import { createTeamEvidenceService, freezeHistoryEvidence, freezeTeamProjection, readTeamTraceView } from './team-evidence';
import type { TeamEvidenceSource } from '../interfaces/internal/native-collaboration';
import type { TeamEvidenceService } from '../interfaces/observation-relationships-service';
import { projectSession } from './session-turns';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { Logger } from '../../foundation/common/logging/logger';
import type { AnalyticalStore, ArtifactStore, TransactionalStore } from '../../foundation/storage';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { NormalizedTraceIntake, ObservationService, ObservationSpan, ObservationTraceDetail, OtlpIntakeMetadata, OtlpTraceIntake, OtlpWireFormat, TraceEvidence, TraceSpanPageQuery } from '../interfaces/trace-service';
import { buildNativeCollaboration } from './native-collaboration';
import type { RelatedLogTrace } from '../interfaces/internal/native-collaboration';
import { deepSeekHarnessSession, frameworkLogTraceId, structureClaudeSubagents } from '../adapters/framework-otlp-logs';
import { frameworkCompletion } from './stored-framework-intake';
import type { AcceptedBatch, BatchRow, JiuwenStructure, ReadActiveSkillVersions, ObservationOperations } from '../interfaces/internal/storage-operations';
import { indexedExecutionTrace, traceRunStatus } from './indexed-observation';
export { traceRunStatus } from './indexed-observation';
import { serializeTraceBundle } from './trace-bundle';
import { withoutDeletedSpans } from './deletion';
import { canonicalObservationJson, parseNormalizedSpans, parseOtlp, parseTraceImport, serializeOtlpSpans } from './trace-input';
import { decodeOtlpWire } from '../adapters/otlp-wire';
import { jiuwenSkillForSnapshot, jiuwenSkillProjection, jiuwenTeamCompletion, normalizeJiuwenTrajectorySpan, presentJiuwenProcessRoot, projectJiuwenAgents, projectJiuwenRoot } from '../adapters/jiuwen-otlp';
import { benchmarkConversationFramework, benchmarkPromptFromSpans, normalizeLegacyBenchmarkSpans } from '../adapters/harbor-benchmark-otlp';
import { hasLangfuseRootUser, isLangfuseSpan, projectLangfuseTrace } from '../adapters/langfuse-otlp';
import { observationError } from '../validation/observation-errors';
import { traceRevision } from './trace-revision';
import type { PrepareIndexedSummary, SummaryBasis } from '../interfaces/internal/trace-summary-projection';
import { logTimingPolicy, logTraceLatencyMs } from './log-trace-timing';
import { presentDeepSeekLogTrace } from './deepseek-log-trace';
import { presentConversationLogTrace } from './conversation-log-trace';

async function untilStored<T>(action: () => Promise<T>, code = 'TRACE_STORAGE_UNAVAILABLE'): Promise<T> {
  try {
    return await action();
  } catch (cause) {
    if (cause instanceof ApplicationError && (cause.definition.code !== 'STORAGE_TRANSACTION_NOT_COMMITTED'
      || !('reason' in cause) || (cause.reason !== 'storage-error' && cause.reason !== 'unavailable'))) throw cause;
    throw observationError(code, 'unavailable', '观测存储暂时不可用。请稍后重试。', true, cause);
  }
}

function hash(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function skillSnapshotKey(value: unknown) {
  return createHash('sha256').update(canonicalObservationJson(value)).digest('hex');
}

function decode(raw: Uint8Array, format: BatchRow['source'],
  { wire, allowEmpty, digest }: { wire?: OtlpWireFormat; allowEmpty?: boolean; digest?: string } = {},
) {
  try {
    const payload: unknown = format === 'otlp' ? decodeOtlpWire(raw, 'traces', wire) :
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    return format === 'otlp' ? { spans: parseOtlp(payload, allowEmpty), summary: undefined } : parseTraceImport(payload, digest ?? hash(raw));
  } catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ERR_BUFFER_TOO_LARGE') {
      throw observationError('TRACE_PAYLOAD_TOO_LARGE', 'payload-too-large', '上传数据超过大小限制。');
    }
    throw format === 'bundle'
      ? observationError('TRACE_INVALID_FORMAT', 'invalid-input', 'Trace 文件格式错误。请选择有效的 Trace 导出文件。', false, cause)
      : observationError('TRACE_INVALID_OTLP', 'invalid-input', 'OTLP 数据格式错误。', false, cause);
  }
}

function publicReceipt(row: BatchRow) {
  return { receiptId: row.receipt_id, state: row.state, sha256: row.content_digest, errorId: row.error_id ?? undefined };
}

function summarize(traceId: string, spans: readonly ObservationSpan[], revision: string, complete = true) {
  const first = spans.reduce<ObservationSpan | undefined>((earliest, span) =>
    !earliest || BigInt(span.startTimeUnixNano) < BigInt(earliest.startTimeUnixNano) ? span : earliest, undefined);
  const timestamp = new Date(Number(BigInt(first?.startTimeUnixNano ?? 0) / 1000000n)).toISOString();
  const root = spans.reduce<ObservationSpan | undefined>((earliest, span) =>
    !span.parentSpanId && (!earliest || BigInt(span.startTimeUnixNano) < BigInt(earliest.startTimeUnixNano)) ? span : earliest, undefined);
  const framework = first?.attributes.framework ?? first?.attributes['agent.framework'] ?? first?.attributes['agent_insight.framework'];
  const partialOpenCode = !root && framework === 'opencode';
  const visible = root ?? (partialOpenCode ? spans.find(span => span.name === 'execution.started') : undefined) ?? first;
  const team = jiuwenTeamCompletion(spans, root);
  const status = frameworkCompletion(spans, root) ? 'success' : partialOpenCode ? 'running' : traceRunStatus(visible, team);
  const reportedDuration = root?.attributes['agent_insight.active_duration_ms'];
  const activeDuration = typeof reportedDuration === 'string' && /^\d+(?:\.\d+)?$/.test(reportedDuration)
    ? Number(reportedDuration) : reportedDuration;
  const latencyMs = typeof activeDuration === 'number' && Number.isFinite(activeDuration) && activeDuration >= 0
    ? activeDuration
    : team?.endTimeUnixNano && visible ? Math.max(0, Number(BigInt(team.endTimeUnixNano) - BigInt(visible.startTimeUnixNano)) / 1e6)
    : complete ? logTraceLatencyMs(spans, visible)
      : logTimingPolicy(visible?.attributes['agent_insight.framework'], visible?.attributes['agent_insight.source']) ? null : undefined;
  return { id: traceId, traceId, timestamp, startedAt: timestamp, revision, spanCount: spans.length,
    name: visible?.name ?? traceId, status, rootSpanId: visible?.spanId, ...(latencyMs !== undefined && { latencyMs }) };
}

function displayUserSpan(spans: readonly ObservationSpan[], rootSpanId: string | undefined, indexedPrompt?: string | null) {
  const root = spans.find(span => span.spanId === rootSpanId);
  const framework = root && benchmarkConversationFramework(root);
  if (!root) return;
  const langfuse = isLangfuseSpan(root);
  if (langfuse ? hasLangfuseRootUser(spans, root.spanId)
    : spans.some(span => span.attributes.role === 'user' || span.attributes.trace_kind === 'user')) return;
  const prompt = langfuse ? root.attributes.query :
    framework ? indexedPrompt === undefined ? benchmarkPromptFromSpans(root, spans, framework) : indexedPrompt : undefined;
  if (typeof prompt !== 'string' || !prompt.trim()) return;
  return {
    traceId: root.traceId,
    spanId: createHash('sha256').update(`${langfuse ? 'langfuse' : 'harbor'}-user:${root.traceId}:${root.spanId}`).digest('hex').slice(0, 16),
    parentSpanId: root.spanId,
    startTimeUnixNano: root.startTimeUnixNano,
    name: 'user',
    attributes: { kind: 'message', role: 'user', content: prompt },
  } satisfies ObservationSpan;
}

function presentTraceSpans(rows: readonly ObservationSpan[], rootSpanId: string | undefined, jiuwenStructure?: JiuwenStructure,
  logStructure?: readonly ObservationSpan[], focus?: string) {
  const logged = presentDeepSeekLogTrace(rows, logStructure) ?? presentConversationLogTrace(rows, logStructure, focus);
  if (logged) return logged;
  const jiuwenSpans = jiuwenStructure?.spans.map(normalizeJiuwenTrajectorySpan);
  const jiuwen = projectJiuwenAgents(jiuwenSpans ?? rows, rootSpanId, jiuwenStructure?.dispatchTargets);
  const project = jiuwenSkillProjection(jiuwenSpans ?? rows, jiuwen);
  const apply = (span: ObservationSpan) => presentJiuwenProcessRoot(project(span));
  if (!jiuwen) return { rootSpanId, spans: structureClaudeSubagents(rows, rootSpanId).map(apply), added: 0 };
  const visible = new Map(rows.map(span => [span.spanId, apply(span)]));
  const context = new Map([...jiuwen.synthetic, ...(jiuwenSpans ?? []).map(apply)].map(span => [span.spanId, span]));
  const include = (id: string | undefined) => {
    while (id && !visible.has(id)) {
      const span = context.get(id);
      if (!span) break;
      visible.set(id, span);
      id = span.parentSpanId;
    }
  };
  include(jiuwen.rootSpanId);
  // A synthetic Agent has no persisted row for the page's focus query to find.
  if (focus && jiuwen.synthetic.some(agent => agent.spanId === focus)) include(focus);
  for (const span of visible.values()) include(span.parentSpanId);
  return { rootSpanId: jiuwen.rootSpanId, spans: [...visible.values()], added: jiuwen.synthetic.length };
}

function checkSnapshot(evidence: TraceEvidence, traceId: string, revision: string) {
  if (evidence.traceId !== traceId || evidence.revision !== revision) {
    throw observationError('TRACE_SNAPSHOT_CONFLICT', 'conflict', '该操作编号已用于保存另一份 Trace 快照。');
  }
  return evidence;
}

export function createObservation(
  transactional: TransactionalStore<ObservationOperations>, analytical: Pick<AnalyticalStore<ObservationOperations>, 'append' | 'query'>,
  artifacts: ArtifactStore, errors: ErrorReporter, logger: Logger, instanceId: string, leaseMs: number,
  prepareSummary?: PrepareIndexedSummary, readActiveSkillVersions?: ReadActiveSkillVersions,
  teamIndex?: TeamEvidenceSource['index'],
): ObservationService & NormalizedTraceIntake & OtlpTraceIntake & {
  teamEvidence(index: TeamEvidenceSource['index']): TeamEvidenceService;
  workOnce(context: WorkspaceContext): Promise<boolean>;
  listIndexedTraceDetails(context: WorkspaceContext, page: {
    cursor: string; limit: number; ownReceiptsOnly?: boolean; fullyIndexedOnly?: boolean;
  }): Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
} {
  async function deletedFor(context: WorkspaceContext, traceIds: readonly string[]) {
    if (!traceIds.length) return new Map<string, Set<string>>();
    const masks = await untilStored(() => transactional.read('observation.deletion-masks', context, { traceIds }));
    const byTrace = new Map<string, Set<string>>();
    for (const mask of masks) {
      if (!byTrace.has(mask.trace_id)) byTrace.set(mask.trace_id, new Set());
      byTrace.get(mask.trace_id)!.add(mask.span_id);
    }
    return byTrace;
  }

  async function readArtifact(context: WorkspaceContext, row: BatchRow) {
    const ref = JSON.parse(row.artifact_ref) as ArtifactRef;
    const body = await untilStored(async () => {
      const stream = await artifacts.read(context, ref);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      return Buffer.concat(chunks);
    }, 'TRACE_ARTIFACT_UNAVAILABLE');
    if (hash(body) !== row.content_digest) {
      throw observationError('TRACE_ARTIFACT_DAMAGED', 'internal', 'Trace 原始数据校验失败。');
    }
    return body;
  }

  async function persistBatch(context: WorkspaceContext, bytes: Uint8Array, source: BatchRow['source'], spans: readonly ObservationSpan[],
    options?: OtlpIntakeMetadata & { key?: string; wire?: OtlpWireFormat; namespace?: string },
  ) {
    // Resolve against the submitting account once. Worker retries must not follow later catalog changes.
    const skillCalls: { traceId: string; name: string; spanKey: string; callKey: string }[] = [];
    let skillBindings: AcceptedBatch['raw']['skillBindings'];
    if (source === 'otlp' && readActiveSkillVersions) {
      const names = new Set<string>();
      const verify = new Set<string>();
      for (const span of spans) {
        const request = jiuwenSkillForSnapshot(span);
        if (!request) continue;
        // Resource enrichment can change the stored span without changing the call.
        const callId = span.attributes['gen_ai.tool.call.id'] ?? span.attributes['gen_ai.tool.id'];
        const callKey = skillSnapshotKey([span.traceId, span.spanId, callId, request.name, request.input, request.output]);
        skillCalls.push({ traceId: span.traceId, name: request.name, spanKey: skillSnapshotKey(span), callKey });
        names.add(request.name);
        if (request.content) verify.add(request.name);
      }
      if (names.size) {
        try {
          skillBindings = await readActiveSkillVersions(context, [...names], [...verify]);
        } catch (error) {
          context.signal?.throwIfAborted();
          errors.capture(error, { requestId: context.requestId, instanceId, module: 'observation' });
        }
      }
    }
    async function* content() { yield bytes; }
    const raw = await untilStored(() => artifacts.put(context, content()), 'TRACE_ARTIFACT_UNAVAILABLE');
    const digest = raw.digest.slice(7);
    const key = options?.key ?? (options?.namespace ? options.namespace + ':' + digest : digest);
    const row = await untilStored(() => transactional.transaction('observation.accept', context, {
      receiptId: randomUUID(), source, key, ...(skillCalls.length && { skillCalls }),
      raw: { ...raw, ...(options?.wire && { otlpWire: options.wire }),
        ...(skillBindings && { skillBindings }),
        ...(options?.observedIp && { observedIp: options.observedIp }),
        ...(options?.captureUsername && { captureUsername: options.captureUsername }) },
      traceIds: [...new Set(spans.map(span => span.traceId))],
    }));
    logger.log('info', 'Trace batch accepted', { requestId: context.requestId, instanceId, module: 'observation', jobId: row.receipt_id });
    return publicReceipt(row);
  }

  async function getReceipt(context: WorkspaceContext, id: string) {
    const row = await untilStored(() => transactional.read('observation.receipt', context, { id }));
    if (!row) throw observationError('TRACE_RECEIPT_NOT_FOUND', 'not-found', '未找到该上报回执。');
    return row;
  }

  async function visibleBatches(context: WorkspaceContext, traceId: string) {
    const batches = await untilStored(() => transactional.read('observation.trace-batches', context, { traceId }));
    if (!batches.length) throw observationError('TRACE_NOT_FOUND', 'not-found', '未找到该 Trace。');
    const receiptIds = batches.filter(batch => batch.state === 'indexed').map(batch => batch.receipt_id);
    if (!receiptIds.length) {
      if (batches.every(batch => batch.state === 'failed')) {
        throw observationError('TRACE_INDEX_FAILED', 'internal', 'Trace 索引未完成。');
      }
      throw observationError('TRACE_INDEXING', 'conflict', 'Trace 已受理，正在建立索引。', true);
    }
    return { batches, receiptIds };
  }

  async function loadDetail(context: WorkspaceContext, traceId: string, boundedTeamView = false) {
    const { batches, receiptIds } = await visibleBatches(context, traceId);
    const [indexed, deleted] = await Promise.all([
      untilStored(() => analytical.query('observation.read-spans', context, { traceIds: [traceId], receiptIds,
        ...(boundedTeamView && { boundedTeamView }) }), 'TRACE_ANALYTICAL_UNAVAILABLE'),
      deletedFor(context, [traceId]),
    ]);
    const mask = deleted.get(traceId) ?? new Set<string>();
    if (mask.has('')) throw observationError('TRACE_NOT_FOUND', 'not-found', '未找到该 Trace。');
    if (boundedTeamView && indexed.length > 1000) {
      throw observationError('TRACE_VIEW_TOO_LARGE', 'payload-too-large', '请分页查看原始链路。');
    }
    const available = projectSession(projectJiuwenRoot(normalizeLegacyBenchmarkSpans(withoutDeletedSpans(indexed, mask)).map(normalizeJiuwenTrajectorySpan)));
    const rawSummary = summarize(traceId, available, traceRevision(receiptIds, [...mask]));
    const { spans, rootSpanId, added } = presentTraceSpans(projectLangfuseTrace(available), rawSummary.rootSpanId);
    const summary = { ...rawSummary, rootSpanId, spanCount: rawSummary.spanCount + added };
    const indexing = batches.some(batch => batch.state !== 'indexed' && batch.state !== 'failed');
    const owners = new Set(batches.filter(batch => batch.state === 'indexed').map(batch => batch.principal_id));
    const [owner] = owners;
    return { mask, owner: owners.size === 1 ? owner : undefined, detail: { ...summary, trace: summary, spans, indexing,
      interactions: { items: spans.map(span => ({ id: span.spanId, name: span.name })) } } };
  }

  async function getDetail(context: WorkspaceContext, traceId: string) {
    return (await loadDetail(context, traceId)).detail;
  }

  async function getTraceSpanPage(context: WorkspaceContext, traceId: string, page: TraceSpanPageQuery) {
    const { batches, receiptIds } = await visibleBatches(context, traceId);
    const mask = (await deletedFor(context, [traceId])).get(traceId) ?? new Set<string>();
    if (mask.has('')) throw observationError('TRACE_NOT_FOUND', 'not-found', '未找到该 Trace。');
    const revision = traceRevision(receiptIds, [...mask]);
    let after: { start: string; id: string } | undefined;
    if (page.cursor) {
      try {
        const [recordedTrace, recordedRevision, start, id] = JSON.parse(Buffer.from(page.cursor, 'base64url').toString('utf8'));
        if (typeof start !== 'string' || typeof id !== 'string' || !/^\d{1,20}$/.test(start) ||
            !/^[0-9a-f]{16}$/.test(id) || recordedTrace !== traceId) throw new Error();
        if (recordedRevision !== revision) {
          throw observationError('TRACE_SPAN_PAGE_STALE', 'conflict', 'Trace 已更新，请刷新详情。', true);
        }
        after = { start, id };
      } catch (error) {
        if (error instanceof ApplicationError) throw error;
        throw observationError('TRACE_INVALID_PAGE', 'invalid-input', '分页参数格式错误。');
      }
    }
    const result = await untilStored(() => analytical.query('observation.span-page', context,
      { traceId, receiptIds, masked: [...mask], revision, limit: page.limit, after, focus: page.focus }),
    'TRACE_ANALYTICAL_UNAVAILABLE');
    const window = result.spans.slice(0, page.limit);
    const stored = [...new Map([...window, ...result.anchors].map(span => [span.spanId, span])).values()];
    const benchmarkRows = normalizeLegacyBenchmarkSpans(stored);
    const rows = projectSession(projectJiuwenRoot(benchmarkRows.map(normalizeJiuwenTrajectorySpan), result.root, result.agentName), result.sessionTurns);
    const rawSummary = { ...summarize(traceId, rows, revision, !page.cursor && result.count <= window.length),
      ...(result.latencyMs !== undefined && { latencyMs: result.latencyMs }),
      ...(result.status && { status: result.status }), ...(result.root && { rootSpanId: result.root }),
      ...(result.timestamp && { timestamp: result.timestamp, startedAt: result.timestamp }), ...(result.name && { name: result.name }) };
    const last = window.at(-1);
    const nextSpanCursor = result.spans.length > page.limit && last
      ? Buffer.from(JSON.stringify([traceId, revision, last.startTimeUnixNano, last.spanId])).toString('base64url')
      : undefined;
    const presented = presentTraceSpans(projectLangfuseTrace(rows, result.langfuseSummary), rawSummary.rootSpanId, result.jiuwenStructure, result.logStructure, page.focus);
    const { rootSpanId, added } = presented;
    const user = after || result.langfuseSummary?.hasUserSpan ? undefined
      : displayUserSpan(presented.spans, rootSpanId, result.benchmarkUserPrompt);
    const spans = presented.spans;
    const summary = { ...rawSummary, rootSpanId, spanCount: result.count + added };
    return { ...summary, trace: summary, spans, nextSpanCursor, summaryTokens: result.tokens,
      ...(user && !mask.has(user.spanId) && { displayUserSpan: user }),
      indexing: batches.some(batch => batch.state === 'accepted'),
      interactions: { items: spans.map(span => ({ id: span.spanId, name: span.name })) } };
  }

  async function relatedLogTraces(context: WorkspaceContext, detail: ObservationTraceDetail, owner: string): Promise<RelatedLogTrace[]> {
    const session = deepSeekHarnessSession(detail.spans);
    const traceIdForSession = (id: string) => frameworkLogTraceId({ ...context, principalId: owner }, 'deepseek-harness', id);
    if (!session || traceIdForSession(session.sessionId) !== detail.traceId) return [];
    const parentTraceId = session.parentId ? traceIdForSession(session.parentId) : undefined;
    const children = await untilStored(() => analytical.query('observation.related-log-traces', context, {
      parentSessionId: session.sessionId, excludeTraceId: detail.traceId,
    }), 'TRACE_ANALYTICAL_UNAVAILABLE');
    const candidates = [...new Set(parentTraceId ? [parentTraceId, ...children] : children)];
    if (!candidates.length) return [];
    const batches = await untilStored(() => transactional.read('observation.related-log-trace-batches', context, {
      traceIds: candidates, expectedOwner: owner,
    }));
    if (!batches.length) return [];
    const traceIds = [...new Set(batches.map(row => row.trace_id))];
    const receiptIds = [...new Set(batches.map(row => row.receipt_id))];
    const [spans, deleted] = await Promise.all([
      untilStored(() => analytical.query('observation.read-spans', context, { traceIds, receiptIds }), 'TRACE_ANALYTICAL_UNAVAILABLE'),
      deletedFor(context, traceIds),
    ]);
    const byTrace = new Map<string, ObservationSpan[]>();
    for (const span of spans) {
      const group = byTrace.get(span.traceId) ?? [];
      group.push(span);
      byTrace.set(span.traceId, group);
    }
    return traceIds.flatMap((id): RelatedLogTrace[] => {
      const mask = deleted.get(id) ?? new Set<string>();
      if (mask.has('')) return [];
      const visible = withoutDeletedSpans(byTrace.get(id) ?? [], mask);
      const other = deepSeekHarnessSession(visible);
      if (!other || traceIdForSession(other.sessionId) !== id) return [];
      const automaticDirection = id === parentTraceId && other.sessionId === session.parentId ? 'parent' :
        other.parentId === session.sessionId ? 'child' : undefined;
      if (!automaticDirection) return [];
      const { rootSpanId, name } = summarize(id, visible, '');
      return [{ direction: automaticDirection, trace: { traceId: id, rootSpanId, name, spans: visible } }];
    });
  }

  async function indexedPage(context: WorkspaceContext, after: string, limit: number,
    ownReceiptsOnly = false, fullyIndexedOnly = false) {
    const batches = await untilStored(() => transactional.read('observation.list', context, { after, limit: limit + 1,
      principalId: ownReceiptsOnly ? context.principalId : undefined, fullyIndexedOnly }));
    const groups = new Map<string, string[]>();
    for (const row of batches) {
      const ids = groups.get(row.trace_id) ?? [];
      ids.push(row.receipt_id);
      groups.set(row.trace_id, ids);
    }
    const traceIds = [...groups.keys()].slice(0, limit);
    const receiptIds = [...new Set(traceIds.flatMap(id => groups.get(id)!))];
    const [spans, deleted] = await Promise.all([
      untilStored(() => analytical.query('observation.read-spans', context, { traceIds, receiptIds }), 'TRACE_ANALYTICAL_UNAVAILABLE'),
      deletedFor(context, traceIds),
    ]);
    const byTrace = new Map<string, ObservationSpan[]>();
    for (const span of spans) {
      const group = byTrace.get(span.traceId) ?? [];
      group.push(span);
      byTrace.set(span.traceId, group);
    }
    return { items: traceIds.flatMap(id => {
      const mask = deleted.get(id) ?? new Set<string>();
      if (mask.has('')) return [];
      const spans = projectSession(projectJiuwenRoot(normalizeLegacyBenchmarkSpans(withoutDeletedSpans(byTrace.get(id) ?? [], mask)).map(normalizeJiuwenTrajectorySpan)));
      const trace = summarize(id, spans, traceRevision(groups.get(id)!, [...mask]));
      return [{ trace, spans: projectLangfuseTrace(spans) }];
    }),
      nextCursor: groups.size > limit ? traceIds.at(-1) : undefined };
  }

  async function workOnce(context: WorkspaceContext) {
    const token = randomUUID();
    const batch = await transactional.transaction('observation.claim', context, { token, leaseMs });
    if (!batch) return false;
    const fields = { requestId: context.requestId, module: 'observation', instanceId, jobId: batch.receipt_id };
    const identity = { id: batch.receipt_id, token };
    const renew = () => transactional.transaction('observation.renew', context, { ...identity, leaseMs });
    let leaseLost = false;
    let renewal: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (renewal || leaseLost) return;
      renewal = renew().then(active => { leaseLost = !active; }, () => { leaseLost = true; })
        .finally(() => { renewal = undefined; });
    }, Math.floor(leaseMs / 3));
    let result: { errorId?: string; retryMs?: number; summaryBasis?: SummaryBasis } = {};
    try {
      const raw = await readArtifact(context, batch);
      const artifact = JSON.parse(batch.artifact_ref) as AcceptedBatch['raw'];
      const decoded = decode(raw, batch.source, { wire: artifact.otlpWire, digest: batch.content_digest });
      const grouped = new Map<string, ObservationSpan[]>();
      for (const span of decoded.spans) {
        const spans = grouped.get(span.traceId) ?? [];
        spans.push(span);
        grouped.set(span.traceId, spans);
      }
      const deleted = await deletedFor(context, [...grouped.keys()]);
      const active = [...grouped].flatMap(([traceId, spans]) => {
        const masks = deleted.get(traceId) ?? new Set<string>();
        return masks.has('') ? [] : withoutDeletedSpans(spans, masks);
      });
      const { captureUsername, skillBindings } = artifact;
      // Receipts accepted before per-call snapshots are keyed by Skill name.
      const bySpan = skillBindings?.[0]?.spanKey !== undefined;
      const bindings = new Map(skillBindings?.map(skill => [skill.spanKey ?? skill.name, skill]));
      const spans = captureUsername || bindings.size ? active.map(span => {
        const request = bindings.size ? jiuwenSkillForSnapshot(span) : undefined;
        const snapshot = request && bindings.get(bySpan ? skillSnapshotKey(span) : request.name);
        const skill = snapshot && 'version' in snapshot ? snapshot : undefined;
        if (!skill && !captureUsername) return span;
        // Calls with the same name in one receipt may have loaded different versions.
        const conflict = (request?.packageDigest && request.packageDigest !== skill?.digest) ||
          (request?.content && createHash('sha256').update(request.content).digest('hex') !== skill?.contentSha256);
        return { ...span, attributes: { ...span.attributes, ...(captureUsername && { traceUser: captureUsername }),
          ...(skill && (conflict ? { 'agent_insight.skill.binding_unverified': true }
            : { 'skill.version': skill.version, 'skill.digest': skill.digest })) } };
      }) : active;
      await untilStored(() => analytical.append('observation.project-spans', context, {
        spans, receiptId: batch.receipt_id, sequenceId: batch.sequence_id, contentDigest: 'sha256:' + batch.content_digest,
      }), 'TRACE_ANALYTICAL_UNAVAILABLE');
      if (prepareSummary) result.summaryBasis = await untilStored(
        () => prepareSummary(context, [...grouped.keys()].sort(), batch.receipt_id), 'TRACE_ANALYTICAL_UNAVAILABLE');
    } catch (error) {
      const { response } = errors.capture(error, fields);
      result = { errorId: response.error_id, retryMs: response.retryable ? Math.min(30_000, 500 * 2 ** Math.min(batch.attempts, 6)) : undefined };
    } finally {
      clearInterval(timer);
      await renewal;
    }
    const finished = !leaseLost && await transactional.transaction('observation.finish', context, { ...identity, ...result });
    if (!finished) {
      logger.log('warn', 'Trace batch completion discarded after lease expiry', { ...fields, code: 'TRACE_STALE_LEASE' });
    }
    return true;
  }

  function scopedDetail(detail: ObservationTraceDetail, executionSpanId: string) {
    const selected = indexedExecutionTrace(detail, executionSpanId);
    if (!selected) throw observationError('TRACE_NOT_FOUND', 'not-found', 'Agent execution not found.');
    return selected;
  }

  async function freeze(context: WorkspaceContext, traceId: string,
    { revision, executionSpanId, includeTeam }: { revision: string; executionSpanId?: string; includeTeam?: boolean }, key: string) {
    if (!/^[0-9a-f]{32}$/.test(traceId) || !/^[0-9a-f]{64}$/.test(revision) || !/^[!-~]{1,512}$/.test(key)) {
      throw observationError('TRACE_INVALID_SNAPSHOT', 'invalid-input', '请提供有效的 Trace、版本和操作编号。');
    }
    if (executionSpanId !== undefined) {
      if (includeTeam) throw observationError('TRACE_INVALID_SNAPSHOT', 'invalid-input', '子执行不能包含其他成员。');
      key = 'execution:' + createHash('sha256').update(JSON.stringify([executionSpanId, key])).digest('hex');
    }
    if (includeTeam) key = 'team:' + createHash('sha256').update(key).digest('hex');
    const previous = await untilStored(() => transactional.read('observation.snapshot-get', context, { key }));
    if (previous) return checkSnapshot(previous, traceId, revision);
    const detail = await getDetail(context, traceId);
    if (detail.revision !== revision) {
      throw observationError('TRACE_REVISION_CHANGED', 'conflict', 'Trace 已更新，请刷新后再保存快照。');
    }
    if (!detail.spans.length) {
      throw observationError('TRACE_ANALYTICAL_UNAVAILABLE', 'unavailable', '暂时无法读取已索引的 Span。', true);
    }
    const history = teamIndex && detail.spans.some(s => s.spanId === detail.rootSpanId &&
      s.attributes['evaluation.team.evidence'] === 'team.history.get' && s.attributes['openjiuwen.execution.subject.kind'] === 'team_leader')
      ? await freezeHistoryEvidence({ load: loadDetail, index: teamIndex }, context, traceId, revision, !!includeTeam, detail)
      : undefined;
    const enriched = history ? { ...detail, spans: history.spans } : detail;
    const selected = executionSpanId === undefined ? enriched : scopedDetail(enriched, executionSpanId);
    const leader = includeTeam && selected.spans.find(s => s.spanId === selected.rootSpanId);
    const projection = history && !executionSpanId ? history.projection : teamIndex && leader && leader.attributes['openjiuwen.execution.subject.kind'] === 'team_leader'
      ? await freezeTeamProjection({ load: loadDetail, index: teamIndex }, context, traceId, revision,
        32 * 1024 ** 2 - serializeTraceBundle(traceId, selected.spans).length - 512)
      : undefined;
    async function* content() { yield serializeTraceBundle(traceId, selected.spans, projection); }
    const artifact = await untilStored(() => artifacts.put(context, content()), 'TRACE_ARTIFACT_UNAVAILABLE');
    const evidence = await untilStored(() => transactional.transaction('observation.snapshot-save', context, {
      key, evidence: { traceId, revision, artifact },
    }));
    return checkSnapshot(evidence, traceId, revision);
  }

  return {
    teamEvidence: index => createTeamEvidenceService({ load: loadDetail, index }),
    async getFrozenSnapshot(context, traceId, artifact) {
      const evidence = await untilStored(() => transactional.read('observation.snapshot-by-artifact', context, { traceId, artifactId: artifact.id }));
      if (!evidence || evidence.artifact.revision !== artifact.revision || evidence.artifact.digest !== artifact.digest) {
        throw observationError('TRACE_SNAPSHOT_NOT_FOUND', 'not-found', '找不到当前调用者提供的 Trace 快照。');
      }
      return evidence;
    },
    async acceptOtlp(context, content, key, wire, metadata) {
      const { spans } = decode(content, 'otlp', { wire });
      return persistBatch(context, content, 'otlp', spans, { key, wire, ...metadata });
    },
    async acceptOtlpExport(context, content, key, wire, metadata) {
      const { spans } = decode(content, 'otlp', { wire, allowEmpty: true });
      if (!spans.length) return;
      return {
        receipt: await persistBatch(context, content, 'otlp', spans, { key, wire, ...metadata }),
        spanCount: spans.length, traceIds: [...new Set(spans.map(span => span.traceId))],
      };
    },
    async acceptSpans(context, input, namespace, metadata) {
      let spans: ObservationSpan[];
      try {
        spans = parseNormalizedSpans(input);
      } catch (cause) {
        throw observationError('TRACE_INVALID_SPANS', 'invalid-input', 'Trace Span 数据格式错误。', false, cause);
      }
      return persistBatch(context, serializeOtlpSpans(spans), 'otlp', spans, { namespace, ...metadata });
    },
    async importTrace(context, content) {
      const { spans, summary } = decode(content, 'bundle');
      const accepted = await persistBatch(context, content, 'bundle', spans);
      const deadline = Date.now() + 6_000;
      while (Date.now() < deadline) {
        const receipt = await getReceipt(context, accepted.receiptId);
        if (receipt.state === 'indexed') return summary!;
        if (receipt.state === 'failed') throw observationError('TRACE_INDEX_FAILED', 'internal', 'Trace 索引未完成。');
        await delay(100, undefined, { signal: context.signal });
      }
      throw observationError('TRACE_IMPORT_PENDING', 'unavailable', '文件已保存，索引尚未完成。可以用同一文件重试。', true);
    },
    async exportTrace(context, traceId) {
      const detail = await getDetail(context, traceId);
      if (!detail.spans.length) {
        throw observationError('TRACE_EXPORT_UNAVAILABLE', 'unavailable', 'Trace 明细暂时不可用，请稍后再导出。', true);
      }
      return serializeTraceBundle(traceId, detail.spans);
    },
    async listTraces(context, { cursor, limit }) {
      const page = await indexedPage(context, cursor, limit);
      return { items: page.items.map(item => item.trace), nextCursor: page.nextCursor };
    },
    async listIndexedTraceDetails(context, { cursor, limit, ownReceiptsOnly, fullyIndexedOnly }) {
      const page = await indexedPage(context, cursor, limit, ownReceiptsOnly, fullyIndexedOnly);
      return { items: page.items.map(({ trace, spans }) => ({ ...trace, spans, trace, interactions: { items: [] } })),
        nextCursor: page.nextCursor };
    },
    freeze,
    async getTraceDetail(context, traceId, executionSpanId) {
      const { detail, mask } = await loadDetail(context, traceId);
      if (executionSpanId !== undefined) return scopedDetail(detail, executionSpanId);
      const user = displayUserSpan(detail.spans, detail.rootSpanId);
      return user && !mask.has(user.spanId) ? { ...detail, displayUserSpan: user } : detail;
    },
    getTraceSpanPage,
    async getTeamTraceView(context, traceId) {
      const load = (ctx: WorkspaceContext, id: string) => loadDetail(ctx, id, true);
      return readTeamTraceView({ load, index: teamIndex }, context, traceId);
    },
    async getNativeCollaboration(context, traceId, page) {
      const { owner, detail } = await loadDetail(context, traceId);
      const related = owner ? await relatedLogTraces(context, detail, owner) : [];
      return buildNativeCollaboration(detail, page.offset, page.limit, related);
    },
    workOnce,
    async getReceipt(context, id) { return publicReceipt(await getReceipt(context, id)); },
    async getRaw(context, id) {
      const row = await getReceipt(context, id);
      if (await untilStored(() => transactional.read('observation.deleted-receipt', context, { receiptId: id }))) {
        throw observationError('OBSERVATION_TRACE_DELETED', 'not-found', 'This raw receipt contains deleted Trace data.');
      }
      return readArtifact(context, row);
    },
  };
}

import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { Page, PageRequest } from '../../foundation/common/shared-interfaces/pagination';
import type { ExecutionArchiveEntry } from './execution-archive-service';
import type { NativeTraceCollaborationService } from './observation-relationships-service';

export interface TraceBatch {
  readonly source: string;
  readonly batch: ArtifactRef;
}

export type Receipt = TraceBatchReceipt;

export interface TraceEvidence {
  readonly traceId: string;
  readonly revision: string;
  readonly artifact: ArtifactRef;
}

export interface TraceEvidenceService {
  freeze(context: WorkspaceContext, traceId: string, input: { readonly revision: string; readonly executionSpanId?: string; readonly includeTeam?: boolean }, key: string): Promise<TraceEvidence>;
}

export type TraceStatus = 'running' | 'success' | 'failed' | 'interrupted' | 'timed_out';

export interface TraceSummary {
  readonly id: string;
  readonly revision: string;
  readonly spanCount: number;
  readonly status: TraceStatus;
  readonly timestamp: string;
  readonly agentName?: string;
}

export interface InteractionSummary {
  readonly id: string;
  readonly name: string;
}

export interface TraceDetail {
  readonly trace: TraceSummary;
  readonly rootSpanId?: string;
  readonly interactions: Page<InteractionSummary>;
}

export type TraceService = ObservationService;

interface LegacyTraceImportResult {
  readonly rootExecutionId: string;
  readonly executionCount: number;
  readonly subagentCount: number;
  readonly spanCount?: never;
}

interface SpanTraceImportResult {
  readonly rootExecutionId: string;
  readonly spanCount: number;
  readonly executionCount?: never;
  readonly subagentCount?: never;
}

export type TraceImportResult = LegacyTraceImportResult | SpanTraceImportResult;

/** 文件导入与采集器上报分别受理。输入为导出文件的原始 JSON 字节。 */
export interface TraceTransferService {
  importTrace(context: WorkspaceContext, content: Uint8Array): Promise<TraceImportResult>;
  exportTrace(context: WorkspaceContext, traceId: string): Promise<Uint8Array>;
}

export interface TraceBatchReceipt {
  readonly receiptId: string;
  readonly state: 'accepted' | 'indexed' | 'failed';
  readonly sha256: string;
  readonly errorId?: string;
}

export interface ObservationTraceSummary extends TraceSummary {
  readonly traceId: string;
  readonly startedAt: string;
  readonly name: string;
  readonly latencyMs?: number | null;
}

export interface ObservationTraceDetail extends ObservationTraceSummary, TraceDetail {
  readonly spans: readonly ObservationSpan[];
  readonly displayUserSpan?: ObservationSpan;
  readonly indexing?: boolean;
  readonly sourceKind?: string;
}

export interface TraceSpanPageQuery {
  readonly limit: number;
  readonly cursor?: string;
  readonly focus?: string;
}

export interface ObservationTraceSpanPage extends ObservationTraceDetail {
  readonly nextSpanCursor?: string;
  readonly summaryTokens?: number;
}

/** Read-only presentation. traceRevision remains the archive identity for all actions. */
export type TeamTraceView = {
  readonly traceId: string;
  readonly traceRevision: string;
} & ({
  readonly state: 'native';
  readonly sourceTraceId: string;
  readonly revision: string;
  readonly spans: readonly ObservationSpan[];
} | {
  readonly state: 'history' | 'pending' | 'conflict' | 'unavailable';
  readonly reason?: 'limit' | 'multiple' | 'mismatch';
});

export interface OtlpWireFormat {
  readonly media: 'json' | 'protobuf';
  readonly compression: 'identity' | 'gzip';
  readonly maxBytes: number;
}

export interface AcceptedOtlpTraces {
  readonly receipt: TraceBatchReceipt;
  readonly spanCount: number;
  readonly traceIds: readonly string[];
}

export interface OtlpIntakeMetadata {
  readonly observedIp?: string;
  readonly captureUsername?: string;
}

export interface OtlpTraceIntake {
  acceptOtlpExport(context: WorkspaceContext, content: Uint8Array, key?: string, wire?: OtlpWireFormat,
    metadata?: OtlpIntakeMetadata): Promise<AcceptedOtlpTraces | undefined>;
}

export interface NormalizedTraceIntake {
  acceptSpans(context: WorkspaceContext, spans: readonly ObservationSpan[], namespace?: string,
    metadata?: OtlpIntakeMetadata): Promise<TraceBatchReceipt>;
}

export interface ObservationService extends TraceTransferService, TraceEvidenceService, NativeTraceCollaborationService {
  getFrozenSnapshot(context: WorkspaceContext, traceId: string | undefined, artifact: Pick<ArtifactRef, 'id' | 'revision' | 'digest'>): Promise<TraceEvidence>;
  acceptOtlp(context: WorkspaceContext, content: Uint8Array, key?: string, wire?: OtlpWireFormat,
    metadata?: OtlpIntakeMetadata): Promise<TraceBatchReceipt>;
  getReceipt(context: WorkspaceContext, id: string): Promise<TraceBatchReceipt>;
  getRaw(context: WorkspaceContext, id: string): Promise<Uint8Array>;
  getTraceDetail(context: WorkspaceContext, id: string, executionSpanId?: string): Promise<ObservationTraceDetail>;
  getTraceSpanPage(context: WorkspaceContext, id: string, page: TraceSpanPageQuery): Promise<ObservationTraceSpanPage>;
  getTeamTraceView(context: WorkspaceContext, id: string): Promise<TeamTraceView>;
  listTraces(context: WorkspaceContext, page: Required<PageRequest>): Promise<Page<ObservationTraceSummary>>;
}

export type TraceTagKind = 'version' | 'business';

export interface TraceTagDraft {
  readonly name: string;
  readonly description: string | null;
  readonly kind: TraceTagKind;
  readonly color: string;
}

export interface TraceTag extends TraceTagDraft {
  readonly id: string;
  readonly usageCount: number;
}

export type ExecutionTag = Pick<TraceTag, 'id' | 'name' | 'kind' | 'color'>;

export interface TaggedTraceExecution extends ExecutionArchiveEntry {
  readonly traceId: string;
  readonly tags: readonly ExecutionTag[];
}

export interface TraceTagService {
  listTags(context: WorkspaceContext): Promise<readonly TraceTag[]>;
  createTag(context: WorkspaceContext, draft: TraceTagDraft): Promise<TraceTag>;
  updateTag(context: WorkspaceContext, tagId: string, draft: TraceTagDraft): Promise<TraceTag>;
  deleteTag(context: WorkspaceContext, tagId: string): Promise<void>;
  findExecutionForTrace(context: WorkspaceContext, traceId: string): Promise<TaggedTraceExecution | undefined>;
  listExecutionTags(context: WorkspaceContext, executionId: string): Promise<readonly ExecutionTag[]>;
  addExecutionTags(context: WorkspaceContext, executionId: string, tagIds: readonly string[]): Promise<readonly ExecutionTag[]>;
  replaceExecutionTags(context: WorkspaceContext, executionId: string, tagIds: readonly string[]): Promise<readonly ExecutionTag[]>;
  removeExecutionTag(context: WorkspaceContext, executionId: string, tagId: string): Promise<readonly ExecutionTag[]>;
}

/** 标准化后的单个 Span。时间是以字符串表示的 Unix 纳秒，避免数值精度损失。 */
export interface ObservationSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano?: string;
  readonly attributes: Readonly<Record<string, ObservationValue>>;
}

export type ObservationValue =
  | string | number | boolean | null
  | readonly ObservationValue[]
  | { readonly [key: string]: ObservationValue };

export const jiuwenFrameworkKeys = ['agent_insight.framework', 'agent.framework', 'agent.insight.framework', 'service.name'] as const;
export const jiuwenFrameworks: readonly string[] = ['jiuwen', 'jiuwenswarm', 'jiuwenswarm-agent', 'openjiuwen'];

export function isJiuwenSpan({ attributes }: Pick<ObservationSpan, 'attributes'>) {
  return jiuwenFrameworkKeys.some(key => {
    const value = attributes[key];
    return typeof value === 'string' && jiuwenFrameworks.includes(value.toLowerCase());
  });
}

// Team OTLP spans and history records can carry an operation without a chat role.
export function traceInteractionCount(spans: readonly ObservationSpan[]): number {
  const team = spans.some(s => ['team_leader', 'team_member'].includes(String(s.attributes['openjiuwen.execution.subject.kind'])));
  return spans.filter(({ attributes: a }) => typeof a.role === 'string' ||
    (team && (a['gen_ai.operation.name'] === 'chat' || a['gen_ai.operation.name'] === 'execute_tool'))).length;
}

export function isAgentOperation(span: Pick<ObservationSpan, 'attributes'>) {
  const operation = span.attributes['gen_ai.operation.name'];
  return operation === 'invoke_agent' || operation === 'execute_agent' || operation === 'create_agent';
}

export function isJiuwenInternalAgentSpan(span: ObservationSpan) {
  const fields = span.attributes;
  const subject = fields['openjiuwen.execution.subject.id'];
  return !!span.parentSpanId && fields['openjiuwen.trace.root'] !== true &&
    (fields['openjiuwen.execution.subject.kind'] === 'main_agent' ||
      (typeof subject === 'string' && !!subject.trim() && fields['deepagent.task.iteration'] != null));
}

export function isJiuwenSkillTool(span: Pick<ObservationSpan, 'attributes'>) {
  return span.attributes['gen_ai.tool.name'] === 'skill_tool' && isJiuwenSpan(span);
}

export function isJiuwenSkillLoader(span: Pick<ObservationSpan, 'attributes'>) {
  return span.attributes.kind === 'skill' && isJiuwenSkillTool(span);
}

export function belongsToJiuwenAgent(load: ObservationSpan, agent: ObservationSpan, single: boolean, linked = true) {
  if (load.attributes['agent_insight.skill.owner_unresolved'] === true || (!single && !linked)) return false;
  const subject = load.attributes['openjiuwen.execution.subject.id'];
  const owner = agent.attributes['openjiuwen.execution.subject.id'];
  // A member's load may be linked to the leader before the member itself arrives.
  if (typeof subject === 'string' && subject.trim()) {
    if (typeof owner === 'string' && owner.trim()) return subject.trim() === owner.trim();
    if (!single) return false;
  }
  // Older single-agent reports omit the parent. A supplied parent can arrive in a later batch.
  return linked || !load.parentSpanId;
}

export function isFailedJiuwenSkillLoad(span: Pick<ObservationSpan, 'attributes'>, parsedResult?: Record<string, unknown>) {
  if (!isJiuwenSkillLoader(span)) return false;
  const a = span.attributes;
  const status = a['otel.status_code'] ?? a.status ?? a.executionStatus ?? a.execution_status;
  if (a['error.type'] || status === 2 || /^(error|failed|failure|timeout|timed_out|interrupted|status_code_error)$/i.test(String(status))) return true;
  let result: unknown = parsedResult ?? a['gen_ai.tool.call.result'] ?? a['gen_ai.tool.output'] ?? a.output;
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch { return false; }
  }
  return !!result && typeof result === 'object' &&
    (('success' in result && result.success === false) || ('error' in result && !!result.error));
}

export function matchesJiuwenSkillLoad(span: ObservationSpan, skill: {
  readonly name: string; readonly version: number; readonly digest?: string; readonly contentSha256?: string;
}) {
  const a = span.attributes;
  if (!isJiuwenSkillLoader(span) || a['agent_insight.skill.binding_unverified'] === true ||
      (a['skill.name'] ?? a.skillName ?? a.skill) !== skill.name) return false;
  const version = a['skill.version'] ?? a.skillVersion;
  if (version != null && version !== skill.version &&
      !(typeof version === 'string' && /^v?\d+$/.test(version) && Number(version.replace(/^v/, '')) === skill.version)) return false;
  const digest = a['skill.digest'] ?? a['agent_insight.skill.digest'];
  const content = a['agent_insight.skill.content_sha256'];
  return (digest == null || digest === skill.digest) && (content == null || content === skill.contentSha256);
}

/** 宿主读取已授权的原始批次，将输入流交给扩展。 */
export interface ObservationAdapterInput extends TraceBatch {
  readonly mediaType: string;
  readonly content: AsyncIterable<Uint8Array>;
}

export interface ObservationAdapter {
  readonly key: string;
  readonly version: string;
  normalize(context: CallContext, batch: ObservationAdapterInput): AsyncIterable<ObservationSpan>;
}

export interface ObservationProcessor {
  readonly key: string;
  readonly version: string;
  readonly stage: 'after-normalize';
  process(context: CallContext, spans: AsyncIterable<ObservationSpan>): AsyncIterable<ObservationSpan>;
}

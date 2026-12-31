import type { TraceDiagnosisRun as DiagnosisRun, DiagnosisModule } from '../interfaces/trace-diagnosis-run-service';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { Logger } from '../../foundation/common/logging/logger';
import type { ArtifactStore } from '../../foundation/storage';
import type { ObservationService, ObservationSpan } from '../../observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../observation/interfaces/observation-browser-service';
import type { TraceDiagnosisRecords, StoredNativeDebugJob } from '../interfaces/internal/trace-diagnosis-records';
import type { TraceDiagnosisAnalyzer, TraceDiagnosisArtifact, TraceDiagnosisMetadata, TraceDiagnosisSubmission, TraceDiagnosisRunService } from '../interfaces/trace-diagnosis-run-service';
import { traceDiagnosisAnalyzer } from '../interfaces/trace-diagnosis-run-service';
import type { DiagnosisInput } from '../interfaces/diagnosis-service';
import type { CaseDiagnosisSnapshot } from '../interfaces/case-diagnosis-service';
import { traceDiagnosisSubmission, traceDiagnosisKey } from '../validation/execution-diagnosis-input';
import { diagnosisError } from '../validation/diagnosis-input';
import { collectDiagnosisSkills, resolveDiagnosisSkill } from './analyze-trace';
import type { ReadDiagnosisSkillDigest, ReportDiagnosisProgress } from '../interfaces/internal/trace-diagnostics';
import { spanBundle } from './trace-diagnosis-source';
import { optimizationFindings } from './trace-diagnosis-optimization';
import { publishedFindings } from './trace-diagnosis-presentation';
import { createNativeDebugWorker } from './native-debug-worker';
import type { NativeDebugReporter } from '../interfaces/internal/native-debug';

const kind = 'trace-diagnosis' as const;
export const traceDiagnosisRunPrefix = 'trace-diagnosis-run-';
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const missing = () => diagnosisError('TRACE_DIAGNOSIS_RUN_NOT_FOUND', 'not-found', 'The diagnosis run was not found.');
const maxBytes = 64 * 1024 ** 2;
const allowedArtifacts = new Set(['catalog','trajectory','profile','scan','review','output','validation','nodes','candidates','source','activity']);
interface JobInput { diagnosis: TraceDiagnosisSubmission; analyzerDigest: string; modelKey: string; summary?: TraceDiagnosisMetadata['summary'] }
function summaryFor(spans: readonly ObservationSpan[]): NonNullable<TraceDiagnosisMetadata['summary']> {
  const root = spans.find(span => !span.parentSpanId) ?? spans[0];
  const a = root.attributes;
  return { title: String(a.label || a.query || root.name).slice(0,240), findingCount: null, modes: [],
    trace: { timestamp: new Date(Number(BigInt(root.startTimeUnixNano) / 1_000_000n)).toISOString(),
      agent: String(a.agentName || a['gen_ai.agent.name'] || root.name), platform: String(a['agent_insight.framework'] || a.framework || '') || undefined } };
}
const status = (job: StoredNativeDebugJob): TraceDiagnosisMetadata['status'] =>
  job.status === 'pending' ? 'queued' : job.status === 'skipped' ? 'stopped' : job.status;
async function* bytes(value: unknown) { yield Buffer.from(JSON.stringify(value)); }

export function createTraceDiagnosisRuns(options: {
  records: TraceDiagnosisRecords;
  observation: Pick<ObservationService, 'getTraceDetail' | 'freeze' | 'getFrozenSnapshot'>;
  projection: ObservationExecutionProjection;
  artifacts: ArtifactStore;
  analyzer?: TraceDiagnosisAnalyzer;
  selectModel(context: WorkspaceContext): Promise<string>;
  readSkillDigest?: ReadDiagnosisSkillDigest;
  logger: Logger;
  reportError: NativeDebugReporter;
  instanceId: string;
}) {
  const { records, observation, artifacts, logger, instanceId } = options;
  function requireAnalyzer() {
    if (!options.analyzer) throw diagnosisError('DIAGNOSIS_ANALYZER_UNAVAILABLE', 'unsupported-operation', 'The legacy diagnosis implementation is not installed.');
    return options.analyzer;
  }
  async function read(context: WorkspaceContext, ref: ArtifactRef) {
    if (!Number.isSafeInteger(ref.sizeBytes) || ref.sizeBytes <= 0 || ref.sizeBytes > maxBytes)
      throw diagnosisError('TRACE_DIAGNOSIS_ARTIFACT_TOO_LARGE', 'payload-too-large', 'The diagnosis artifact exceeds its read limit.');
    let size = 0;
    const parts: Uint8Array[] = [];
    for await (const part of await artifacts.read(context, ref)) {
      size += part.length;
      if (size > ref.sizeBytes) throw diagnosisError('TRACE_DIAGNOSIS_ARTIFACT_INVALID', 'unavailable', 'The diagnosis artifact size changed.');
      parts.push(part);
    }
    if (size !== ref.sizeBytes) throw diagnosisError('TRACE_DIAGNOSIS_ARTIFACT_INVALID', 'unavailable', 'The diagnosis artifact is incomplete.');
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size))); }
    catch { throw diagnosisError('TRACE_DIAGNOSIS_ARTIFACT_INVALID', 'unavailable', 'The diagnosis artifact is invalid.'); }
  }
  async function snapshotSpans(context: WorkspaceContext, input: TraceDiagnosisSubmission) {
    if (input.evidence.length !== 1) throw diagnosisError('TRACE_DIAGNOSIS_TRACE_REQUIRED', 'invalid-content', 'Select exactly one frozen Trace.');
    const spans: ObservationSpan[] = [];
    let totalBytes = 0;
    for (const evidence of input.evidence) {
      const snapshot = await observation.getFrozenSnapshot(context, evidence.traceId, evidence.artifact);
      totalBytes += snapshot.artifact.sizeBytes;
      if (totalBytes > maxBytes) throw diagnosisError('TRACE_DIAGNOSIS_INPUT_TOO_LARGE', 'payload-too-large', 'The diagnosis input exceeds its read limit.');
      const bundle = await read(context, snapshot.artifact);
      if (bundle.format !== 'agent-insight.trace-bundle' || bundle.version !== 2 || bundle.traceId !== evidence.traceId ||
        !Array.isArray(bundle.spans) || !bundle.spans.length || bundle.spans.some((s: ObservationSpan) => s.traceId !== bundle.traceId || !s.spanId || !s.attributes))
        throw diagnosisError('TRACE_DIAGNOSIS_INPUT_INVALID', 'invalid-content', 'The frozen Trace is invalid.');
      spans.push(...bundle.spans);
    }
    if (!spans.length || new Set(spans.map(s => s.traceId)).size !== 1) throw diagnosisError('TRACE_DIAGNOSIS_TRACE_REQUIRED', 'invalid-content', 'Select exactly one frozen Trace.');
    const selection = input.executionId ? options.projection.identify(input.executionId) : undefined;
    if (input.executionId && (!selection || selection.traceId !== spans[0].traceId)) throw diagnosisError('TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
    if (selection?.spanId) {
      const included = new Set([selection.spanId]);
      for (let before = -1; before !== included.size;) {
        before = included.size;
        for (const span of spans) if (span.parentSpanId && included.has(span.parentSpanId)) included.add(span.spanId);
      }
      const selected = spans.filter(s => included.has(s.spanId));
      if (!selected.some(s => s.spanId === selection.spanId)) throw diagnosisError('TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
      return selected;
    }
    return spans;
  }
  async function analyze(context: WorkspaceContext, id: string, input: TraceDiagnosisSubmission, evaluation?: CaseDiagnosisSnapshot,
    update?: ReportDiagnosisProgress, checkpoint?: (run: DiagnosisRun) => Promise<void>): Promise<DiagnosisRun> {
    const analyzer = requireAnalyzer();
    const modelKey = await options.selectModel(context);
    const spans = await snapshotSpans(context, input);
    if (!spans.length) throw diagnosisError('TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
    const traceId = spans[0].traceId;
    const meta: TraceDiagnosisMetadata = { executionId: input.executionId ?? traceId, anchors: input.anchors ?? [], status: 'running',
      phase: 'prepare', artifacts: {}, updatedAt: new Date().toISOString(), summary: summaryFor(spans), activities: [] };
    const skills = (await Promise.all(collectDiagnosisSkills(spans).map(skill => resolveDiagnosisSkill(context, skill, options.readSkillDigest)))).filter(skill => skill !== undefined);
    const base: DiagnosisRun = { id, state: 'running', analyzer: analyzer.ref, evidence: input.evidence, caseSnapshot: evaluation, skills };
    const publishedHashes = new Map<string, string>();
    let checkpointQueue = Promise.resolve();
    function save() {
      const snapshot = { ...base, diagnosisDetails: { ...meta, artifacts: { ...meta.artifacts } } };
      const next = checkpointQueue.then(() => checkpoint?.(snapshot));
      checkpointQueue = next.then(() => {}, () => {});
      return next;
    }
    await update?.('trace', 'running');
    const result = await analyzer.analyze(context, { traceId, spans, modelKey, anchors: meta.anchors, evaluation,
      async activity(event) {
        meta.activities = [...(meta.activities ?? []), event].slice(-300);
        await save();
      },
      async publish(phase, data) {
        context.signal?.throwIfAborted();
        for (const [key, value] of Object.entries({ ...data.artifacts, ...(data.candidates !== undefined && { candidates: data.candidates }), ...(data.nodes !== undefined && { nodes: data.nodes }) })) {
          const digest = hash(value);
          if (publishedHashes.get(key) === digest) continue;
          meta.artifacts[key as TraceDiagnosisArtifact] = await artifacts.put(context, bytes(value));
          publishedHashes.set(key, digest);
        }
        meta.phase = phase; meta.updatedAt = new Date().toISOString();
        await save();
        logger.log('info', 'Diagnosis stage saved', { requestId: context.requestId, jobId: id, module: 'diagnosis', instanceId },
          { operation: 'diagnosis.' + phase, count: Object.keys(meta.artifacts).length });
      },
    });
    if (!result.artifacts.validation?.passed) throw diagnosisError('TRACE_DIAGNOSIS_OUTPUT_INVALID', 'upstream-failure', 'The diagnosis report did not pass verification.');
    await update?.('trace', 'completed');
    await update?.('report', 'running');
    const findings = optimizationFindings(result.artifacts);
    const published = publishedFindings(result.artifacts.output);
    meta.summary = { ...summaryFor(spans), findingCount: published.length, modes: [...new Set(published.map(({ f }) => f.fm_type))].sort() };

    const report = await artifacts.put(context, bytes({ format: 'agent-insight.diagnosis-report', version: 2,
      analyzer: analyzer.ref, evidence: input.evidence, artifacts: result.artifacts, ...(evaluation && { evaluation }) }));
    const completed: DiagnosisRun = { ...base, state: 'completed', report,
      diagnosisDetails: { ...meta, status: 'done' }, findings: findings.findings.map(finding => ({ code: finding.id,
        explanation: [finding.summary, finding.evidence, finding.correctionGuidance].join('\n'), evidence: input.evidence,
        ...(!findings.eligibility[finding.id] && skills.length === 1 && skills[0].digest && { skill: skills[0] }),
      })) };
    await update?.('report', 'completed');
    return completed;
  }
  function view(job: StoredNativeDebugJob): DiagnosisRun {
    const input = job.input as JobInput;
    const saved = job.result as DiagnosisRun | undefined;
    return { ...saved, id: job.id, createdAt: job.createdAt, state: job.status === 'done' ? 'completed' : job.status === 'pending' ? 'queued' : job.status === 'running' ? 'running' : 'failed',
      analyzer: saved?.analyzer ?? input.diagnosis.analyzer ?? traceDiagnosisAnalyzer, evidence: input.diagnosis.evidence, failure: job.error,
      diagnosisDetails: { executionId: input.diagnosis.executionId ?? input.diagnosis.evidence[0]?.traceId ?? '', anchors: input.diagnosis.anchors ?? [],
        phase: 'prepare', artifacts: {}, summary: input.summary, updatedAt: job.finishedAt ?? job.startedAt ?? job.createdAt, ...saved?.diagnosisDetails, startedAt: job.startedAt ? Date.parse(job.startedAt) : undefined, finishedAt: job.finishedAt ? Date.parse(job.finishedAt) : undefined, status: status(job) } };
  }
  const workOnce = createNativeDebugWorker(records, [kind], options.reportError, async (context, job) => {
    const input = job.input as JobInput;
    const analyzer = requireAnalyzer();
    if (input.analyzerDigest !== analyzer.digest) throw diagnosisError('TRACE_DIAGNOSIS_ANALYZER_CHANGED', 'conflict', 'The analyzer changed. Submit a new diagnosis.');
    if (input.modelKey !== await options.selectModel(context)) throw diagnosisError('TRACE_DIAGNOSIS_MODEL_CHANGED', 'conflict', 'The selected diagnosis model changed. Submit a new diagnosis.');
    return analyze(context, job.id, input.diagnosis, undefined, undefined, async run => {
      if (!await records.progress(context, job, run)) throw diagnosisError('TRACE_DIAGNOSIS_LEASE_LOST', 'conflict', 'The diagnosis execution lease is no longer valid.');
    });
  }, { logger, instanceId });
  const service: TraceDiagnosisRunService = {
    async startRun(context, request, key) {
      request = traceDiagnosisSubmission(request); key = traceDiagnosisKey(key);
      const digest = hash(request);
      const prior = await records.previouslySubmitted(context, kind, key, digest);
      if (prior) return { id: prior.id };
      const analyzer = requireAnalyzer();
      if (request.analyzer && (request.analyzer.key !== analyzer.ref.key || request.analyzer.version !== analyzer.ref.version))
        throw diagnosisError('DIAGNOSIS_ANALYZER_UNAVAILABLE', 'unsupported-operation', 'The requested diagnosis analyzer is unavailable.');
      const input = { ...request };
      if (!input.evidence.length && input.executionId) {
        const target = options.projection.identify(input.executionId);
        if (!target) throw diagnosisError('TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
        const trace = await observation.getTraceDetail(context, target.traceId);
        if (trace.indexing) throw diagnosisError('TRACE_DIAGNOSIS_TRACE_INDEXING', 'conflict', 'Wait for the Trace to finish indexing.');
        const snapshot = await observation.freeze(context, trace.traceId, { revision: trace.revision, ...(!target.spanId && trace.spans.some(s => s.spanId === trace.rootSpanId &&
        s.attributes['openjiuwen.execution.subject.kind'] === 'team_leader') && { includeTeam: true }), ...(target.spanId && { executionSpanId: target.spanId }) }, 'trace-diagnosis:' + hash([key, digest]));
        input.evidence = [{ traceId: snapshot.traceId, artifact: snapshot.artifact }];
      }
      const spans = await snapshotSpans(context, input);
      const modelKey = await options.selectModel(context);
      await analyzer.catalog();
      const job = await records.submit(context, kind, { key, digest, fingerprint: hash([input, analyzer.digest, modelKey]),
        input: { diagnosis: input, analyzerDigest: analyzer.digest, modelKey, summary: summaryFor(spans) } satisfies JobInput });
      logger.log('info', 'Diagnosis request accepted', { requestId: context.requestId, jobId: job.id, module: 'diagnosis', instanceId }, { operation: 'diagnosis.submit' });
      return { id: job.id };
    },
    async getRun(context, id) {
      const selectedKind = id.startsWith('case-diagnosis-run-') ? 'case-diagnosis' : kind;
      const job = await records.job(context, selectedKind, id);
      if (!job) throw missing();
      if (selectedKind === 'case-diagnosis') {
        const input = job.input as { diagnosis: DiagnosisInput; snapshot: CaseDiagnosisSnapshot };
        const partial = job.result as DiagnosisRun | undefined;
        return { ...partial, id, createdAt: job.createdAt, analyzer: partial?.analyzer ?? input.diagnosis.analyzer ?? traceDiagnosisAnalyzer, evidence: input.diagnosis.evidence,
          caseSnapshot: input.snapshot, failure: job.error, state: job.status === 'done' ? 'completed' : job.status === 'pending' ? 'queued' : job.status === 'running' ? 'running' : 'failed',
          diagnosisDetails: { executionId: input.snapshot.executionSpanId ? input.snapshot.traceId + ':' + input.snapshot.executionSpanId : input.snapshot.traceId ?? '', anchors: [], phase: 'prepare', artifacts: {}, updatedAt: job.createdAt,
            ...partial?.diagnosisDetails, status: status(job) } };
      }
      return view(job);
    },
    async listRuns(context, executionId) {
      const runs = (await records.listJobs(context, kind)).map(view).filter(run => !executionId || run.diagnosisDetails?.executionId === executionId);
      return runs.map(({ id, createdAt, state, analyzer, diagnosisDetails }) => ({ id, createdAt, state, analyzer, diagnosisDetails }));
    },
    async deleteRuns(context, ids) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(id => typeof id !== 'string' || !id.startsWith(traceDiagnosisRunPrefix)))
        throw diagnosisError('TRACE_DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Select valid diagnosis runs.');
      const result = await records.deleteRuns(context, [...new Set(ids)]);
      logger.log('info', 'Diagnosis history deleted', { requestId: context.requestId, module: 'diagnosis', instanceId }, { operation: 'diagnosis.delete-history', count: result.deletedIds.length });
      return result;
    },
    async stopRun(context, id) {
      await service.getRun(context, id);
      await records.cancel(context, id.startsWith('case-diagnosis-run-') ? 'case-diagnosis' : kind, id);
      logger.log('info', 'Diagnosis stop requested', { requestId: context.requestId, jobId: id, module: 'diagnosis', instanceId, code: 'TRACE_DIAGNOSIS_STOP_REQUESTED' }, { operation: 'diagnosis.stop' });
      return service.getRun(context, id);
    },
    async getArtifact(context, id, key) {
      if (!allowedArtifacts.has(key)) throw diagnosisError('TRACE_DIAGNOSIS_ARTIFACT_NOT_FOUND', 'not-found', 'The diagnosis artifact was not found.');
      const job = await records.job(context, id.startsWith('case-diagnosis-run-') ? 'case-diagnosis' : kind, id);
      if (!job) throw missing();
      if(key==='catalog'){const input=job.input as JobInput;return options.analyzer&&input.analyzerDigest===options.analyzer.digest?options.analyzer.catalog():{};}
      if (key === 'source') {
        const spans = await snapshotSpans(context, (job.input as JobInput).diagnosis);
        return spanBundle(spans[0].traceId, spans);
      }
      if (key === 'activity') return (job.result as DiagnosisRun | undefined)?.diagnosisDetails?.activities ?? [];
      if (['output','validation'].includes(key) && job.status !== 'done') throw diagnosisError('TRACE_DIAGNOSIS_ARTIFACT_NOT_READY', 'conflict', 'The final diagnosis report has not been published.');
      const ref = (job.result as DiagnosisRun | undefined)?.diagnosisDetails?.artifacts[key];
      if (!ref) throw diagnosisError('TRACE_DIAGNOSIS_ARTIFACT_NOT_FOUND', 'not-found', 'The diagnosis artifact was not found.');
      return read(context, ref);
    },
    catalog: () => options.analyzer?.catalog() ?? Promise.resolve({}),
  };
  return { ...service, viewJob:view, analyze, workOnce, matchesRunId: (id: string) => id.startsWith(traceDiagnosisRunPrefix) };
}

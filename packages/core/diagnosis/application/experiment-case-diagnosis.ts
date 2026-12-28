import { createHash } from 'node:crypto';
import { caseDiagnosisContext, readCaseDiagnosisContext } from '../interfaces/case-diagnosis-context';
import type { DiagnosisSourceTaskService } from '../interfaces/diagnosis-plugin-service';
import type { CaseDiagnosisSnapshot, CaseDiagnosisStartInput } from '../interfaces/case-diagnosis-service';
import { triggerDescriptionFile, type ArtifactDiagnosisBundle } from '../interfaces/artifact-diagnosis';
import type { DiagnosisCapability, DiagnosisPluginSubmission } from '../interfaces/diagnosis-plugin-service';
import type { DiagnosisInput } from '../interfaces/diagnosis-service';
import type { ExperimentManagementReader, ManagedExperiment } from '../../evaluation/interfaces/experiment-management-service';
import type { WorkbenchCaseEvidenceReader } from '../../evaluation/interfaces/workbench-evaluation-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { traceInteractionCount, type ObservationService, type TraceEvidence } from '../../observation/interfaces/trace-service';
import type { CaseDiagnosisService, CaseDiagnosisTarget } from '../interfaces/case-diagnosis-service';
import type { CaseDiagnosisReader, CaseDiagnosisRecords } from '../interfaces/internal/case-diagnosis-records';
import { caseDiagnosisResultIds, caseDiagnosisStartInput, diagnosisError } from '../validation/diagnosis-input';

const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createExperimentCaseDiagnosis(
  experiments: ExperimentManagementReader,
  observation: Pick<ObservationService, 'getTraceDetail' | 'freeze'>,
  records: CaseDiagnosisRecords & { checkCapability(context: WorkspaceContext, input: DiagnosisPluginSubmission): Promise<DiagnosisCapability> },
  benchmark?: { matches: (experimentId: string) => boolean; read: CaseDiagnosisReader; evidence?(context: WorkspaceContext, target: CaseDiagnosisTarget): Promise<DiagnosisInput['evidence']> },
  workbench?: WorkbenchCaseEvidenceReader & {
    matches(experimentId: string): boolean;
    readSnapshot(context: WorkspaceContext, source: TraceEvidence): Promise<TraceEvidence & { interactionCount: number }>;
    freezeArtifact(context: WorkspaceContext, bundle: ArtifactDiagnosisBundle): Promise<DiagnosisInput['evidence'][number]>;
  },
): CaseDiagnosisService {
  async function readTrace(context: WorkspaceContext, id: string, executionSpanId?: string) {
    try { return await observation.getTraceDetail(context, id, executionSpanId); }
    catch (error) {
      if (error instanceof ApplicationError && error.definition.category === 'not-found') return undefined;
      throw error;
    }
  }

  async function readCase(context: WorkspaceContext, experimentId: string, caseId: string): Promise<CaseDiagnosisTarget & { pinned?: TraceEvidence }> {
    if (benchmark?.matches(experimentId)) {
      const target = await benchmark.read(context, experimentId, caseId);
      const trace = target.traceId ? await readTrace(context, target.traceId) : undefined;
      return { ...target, traceRevision: trace && !trace.indexing ? trace.revision : undefined,
        interactionCount: traceInteractionCount(trace?.spans ?? []) };
    }
    const native = workbench?.matches(experimentId) ? await workbench.readCaseEvidence(context, experimentId, caseId) : undefined;
    const result: ManagedExperiment = native?.detail ?? await experiments.readCases(context, experimentId, caseId);
    const item = result.cases.find(row => row.id === caseId);
    if (!item || result.id !== experimentId) throw diagnosisError('CASE_DIAGNOSIS_CASE_NOT_FOUND', 'not-found', 'Experiment case not found.');
    const pinned = native?.pinned ? await workbench!.readSnapshot(context, native.pinned) : item.traceId && item.traceRevision
      ? await experiments.readPinnedCaseTrace?.(context, experimentId, caseId) : undefined;
    if (pinned && (pinned.traceId !== item.traceId || pinned.revision !== (native?.pinned?.revision ?? item.traceRevision))) {
      throw diagnosisError('CASE_DIAGNOSIS_INPUT_CHANGED', 'conflict', 'The evidence changed. Preview it again.');
    }
    const trace = !pinned && item.traceId ? await readTrace(context, item.traceId, item.executionSpanId) : undefined;
    const usable = trace && trace.traceId === item.traceId && !trace.indexing && (!item.traceRevision || item.traceRevision === trace.revision) ? trace : undefined;
    return {
      experimentName: result.name, input: item.input, actualOutput: item.actualOutput ?? '', referenceOutput: item.expectedOutput ?? null,
      ...(native?.trigger && { trigger: native.trigger }),
      ...((usable || native?.trigger) && native?.skill && { skill: native.skill }),
      pinned, traceId: item.traceId, traceRevision: pinned?.revision ?? usable?.revision, ...(item.executionSpanId && { executionSpanId: item.executionSpanId }),
      interactionCount: pinned?.interactionCount ?? traceInteractionCount(usable?.spans ?? []),
      results: result.results.filter(row => row.caseId === caseId).map(row => ({
        id: row.id, evaluator: row.evaluator.key, version: row.evaluator.version, score: row.score ?? null,
        summary: row.status === 'unscored' ? row.reason : undefined, evidence: row.evidence,
        humanScore: row.humanScore, humanReason: row.humanReason,
      })),
    };
  }

  async function evidenceFor(context: WorkspaceContext, snapshot: CaseDiagnosisTarget, inputHash: string, pinned?: TraceEvidence): Promise<DiagnosisInput['evidence']> {
    const evidence: DiagnosisInput['evidence'][number][] = [];
    if (snapshot.trigger && !snapshot.traceId && workbench) {
      const { input, actualOutput, referenceOutput, results, trigger: { description } } = snapshot;
      const digest = createHash('sha256').update(description).digest('hex');
      return [await workbench.freezeArtifact(context, {
        format: 'agent-insight.diagnosis-artifacts', version: 1, task: { input, actualOutput, referenceOutput, results },
        files: [{ id: triggerDescriptionFile, name: triggerDescriptionFile, mediaType: 'text/plain', digest,
          content: description, truncated: false }], omitted: [],
      })];
    }
    if (snapshot.traceId && snapshot.traceRevision) {
      const frozen = pinned ?? await observation.freeze(context, snapshot.traceId, { revision: snapshot.traceRevision, ...(snapshot.executionSpanId && { executionSpanId: snapshot.executionSpanId }) }, 'case-preview:' + inputHash);
      if (frozen.traceId !== snapshot.traceId || frozen.revision !== snapshot.traceRevision) {
        throw diagnosisError('CASE_DIAGNOSIS_INPUT_CHANGED', 'conflict', 'The evidence changed. Preview it again.');
      }
      evidence.push({ kind: 'trace', schema: { type: 'agent-insight.trace-bundle', version: '2' }, role: 'primary', traceId: snapshot.traceId,
        artifact: { id: frozen.artifact.id, revision: frozen.artifact.revision, digest: frozen.artifact.digest } });
    }
    if (snapshot.artifacts?.length && benchmark?.evidence) evidence.push(...await benchmark.evidence(context, snapshot));
    return evidence;
  }

  async function prepare(context: WorkspaceContext, experimentId: string, caseId: string, resultIds: string[],
    review?: CaseDiagnosisStartInput['review']) {
    const selected = new Set(caseDiagnosisResultIds(resultIds));
    const { pinned, ...target } = await readCase(context, experimentId, caseId);
    const results = target.results.filter(row => selected.has(row.id)).sort((a, b) => a.id.localeCompare(b.id));
    if (results.length !== selected.size) {
      throw diagnosisError('CASE_DIAGNOSIS_RESULT_NOT_FOUND', 'not-found', 'A selected evaluation result is missing.');
    }
    const snapshot = { ...target, results };
    if (review && (!pinned || snapshot.executionSpanId || !teamResults(results))) {
      throw diagnosisError('TRACE_DIAGNOSIS_INPUT_INVALID', 'invalid-content', 'Team review requires frozen team scores and their full execution.');
    }
    const analyzer = review && { key: review, version: '1' };
    const inputHash = fingerprint(snapshot);
    const evidence = await evidenceFor(context, snapshot, inputHash, pinned);
    const capability = snapshot.artifacts?.length && !evidence.length && benchmark?.evidence
      ? { available: false, missingEvidence: ['artifacts'], code: 'DIAGNOSIS_ARTIFACTS_UNREADABLE' }
      : await records.checkCapability(context, { evidence, options: {}, analyzer });
    return { inputHash, snapshot, capability, evidence, analyzer };
  }

  return {
    async preview(context, experimentId, caseId, resultIds) {
      const { inputHash, snapshot, capability } = await prepare(context, experimentId, caseId, resultIds);
      return { inputHash, snapshot, capability };
    },
    async list(context, experimentId, caseId) {
      const target = await readCase(context, experimentId, caseId);
      return {
        candidates: target.results.filter(result => result.score !== null),
        runs: await records.listCaseRuns(context, { experimentId, caseId }),
      };
    },
    async start(context, experimentId, caseId, request) {
      const input = caseDiagnosisStartInput({ ...request }, request.key);
      {
        const previous = await records.findQueuedCaseRun?.(context, experimentId, caseId, input.key, input.expectedInputHash, input.resultIds, input.review);
        if (previous) return { id: previous.id, state: previous.state ?? 'queued' };
      }
      const { inputHash, snapshot, capability, evidence, analyzer } = await prepare(context, experimentId, caseId, input.resultIds, input.review);
      if (inputHash !== input.expectedInputHash) {
        throw diagnosisError('CASE_DIAGNOSIS_INPUT_CHANGED', 'conflict', 'The evidence changed. Preview it again.');
      }
      const storedSnapshot = { experimentId, caseId, inputHash, ...snapshot };
      if (Buffer.byteLength(JSON.stringify(storedSnapshot)) > 16 * 1024 ** 2) {
        throw diagnosisError('CASE_DIAGNOSIS_INPUT_TOO_LARGE', 'payload-too-large', 'The diagnosis input snapshot is too large.');
      }
      if (!capability.available) throw diagnosisError(capability.code ?? 'DIAGNOSIS_EVIDENCE_REQUIRED', 'invalid-content', 'The selected diagnosis method requires additional evidence.');
      if (input.background && records.queueCaseRun) {
        const { id, state } = await records.queueCaseRun(context, { evidence, analyzer }, input.key, storedSnapshot);
        return { id, state: state ?? 'queued' };
      }
      const { id, state: acceptedState } = await records.startCaseRun(context, { evidence, analyzer }, input.key, storedSnapshot);
      return { id, state: acceptedState ?? 'completed' };
    },
  };
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const caseSource = (experimentId: string, caseId: string) => ({ type: 'experiment.case', id: hash([experimentId, caseId]) });
const digest = (inputHash: string, resultIds: readonly string[], review?: string) =>
  hash([inputHash, [...resultIds].sort(), ...(review ? [review] : [])]);
const teamResults = (results: CaseDiagnosisTarget['results']) => results.length > 0 && results.every(result =>
  result.version === '1.0.0' && ['preset-team-valid-ids', 'preset-team-checks'].includes(result.evaluator));

/** Source correlation only. All jobs, leases, progress, cancellation and errors belong to the common task service. */
export function createCaseDiagnosisTasks(tasks: DiagnosisSourceTaskService, teamFallback?: DiagnosisInput['analyzer']) {
  async function startCaseRun(context: WorkspaceContext, input: DiagnosisInput, key: string, snapshot: CaseDiagnosisSnapshot) {
    const executionId = snapshot.executionSpanId ? snapshot.traceId + ':' + snapshot.executionSpanId : snapshot.traceId;
    const request = { ...input, executionId: input.evidence.some(source => (source.kind ?? (source.traceId ? 'trace' : 'artifact')) === 'trace') ? executionId : undefined };
    const origin = {
      source: caseSource(snapshot.experimentId, snapshot.caseId), contexts: [caseDiagnosisContext(snapshot)],
      digest: digest(snapshot.inputHash, snapshot.results.map(result => result.id), input.analyzer?.key),
    };
    // Only an unconfigured model permits the narrow, deterministic review. Never retry
    // arbitrary model failures or drop other evaluator types from the frozen selection.
    const accepted = await tasks.startSourceRun(context, request, key, origin).catch(error => {
      if (!teamFallback || input.analyzer || !request.executionId || !snapshot.traceId || request.evidence.length !== 1 ||
          request.evidence[0].traceId !== snapshot.traceId || !snapshot.results.length ||
          !(error instanceof ApplicationError) || error.definition.code !== 'DIAGNOSIS_MODEL_REQUIRED' ||
          !teamResults(snapshot.results)) throw error;
      return tasks.startSourceRun(context, { ...request, analyzer: teamFallback }, key, origin);
    });
    return { id: accepted.id, state: (await tasks.getRun(context, accepted.id)).state };
  }
  return {
    startCaseRun,
    queueCaseRun: startCaseRun,
    checkCapability: tasks.checkCapability,
    async findQueuedCaseRun(context: WorkspaceContext, experimentId: string, caseId: string, key: string, inputHash: string,
      resultIds: readonly string[], review?: CaseDiagnosisStartInput['review']) {
      const run = await tasks.findSourceRun(context, caseSource(experimentId, caseId), key, digest(inputHash, resultIds, review));
      return run && { id: run.id, state: run.state };
    },
    async listCaseRuns(context: WorkspaceContext, subject: { experimentId: string; caseId: string }) {
      return (await tasks.listSourceRuns(context, caseSource(subject.experimentId, subject.caseId)))
        .slice(0, 10).map(run => {
          const inputHash = readCaseDiagnosisContext(run)?.inputHash;
          return { id: run.id, state: run.state, createdAt: run.createdAt!, ...(inputHash && { inputHash }) };
        });
    },
  } satisfies CaseDiagnosisRecords & { checkCapability: typeof tasks.checkCapability };
}

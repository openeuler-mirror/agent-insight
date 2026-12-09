import { createHash } from 'node:crypto';
import type { DiagnosisInput } from '../interfaces/diagnosis-service';
import type { ExperimentManagementReader } from '../../evaluation/interfaces/experiment-management-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import type { CaseDiagnosisService, CaseDiagnosisTarget } from '../interfaces/case-diagnosis-service';
import type { CaseDiagnosisReader, CaseDiagnosisRecords } from '../interfaces/internal/case-diagnosis-records';
import { caseDiagnosisResultIds, caseDiagnosisStartInput, diagnosisError } from '../validation/diagnosis-input';

const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createExperimentCaseDiagnosis(
  experiments: ExperimentManagementReader,
  observation: Pick<ObservationService, 'getTraceDetail' | 'freeze'>,
  records: CaseDiagnosisRecords,
  benchmark?: { matches: (experimentId: string) => boolean; read: CaseDiagnosisReader },
): CaseDiagnosisService {
  async function readTrace(context: WorkspaceContext, id: string) {
    try { return await observation.getTraceDetail(context, id); }
    catch (error) {
      if (error instanceof ApplicationError && error.definition.category === 'not-found') return undefined;
      throw error;
    }
  }

  async function readCase(context: WorkspaceContext, experimentId: string, caseId: string): Promise<CaseDiagnosisTarget> {
    if (benchmark?.matches(experimentId)) {
      const target = await benchmark.read(context, experimentId, caseId);
      const trace = target.traceId ? await readTrace(context, target.traceId) : undefined;
      return { ...target, traceRevision: trace?.revision,
        interactionCount: trace?.spans.filter(span => typeof span.attributes.role === 'string').length ?? 0 };
    }
    const result = await experiments.readCases(context, experimentId, caseId);
    const item = result.cases.find(row => row.id === caseId);
    if (!item) throw diagnosisError('CASE_DIAGNOSIS_CASE_NOT_FOUND', 'not-found', 'Experiment case not found.');
    const trace = item.traceId ? await readTrace(context, item.traceId) : undefined;
    const usable = trace && (!item.traceRevision || item.traceRevision === trace.revision) ? trace : undefined;
    return {
      experimentName: result.name, input: item.input, actualOutput: item.actualOutput ?? '', referenceOutput: item.expectedOutput ?? null,
      traceId: item.traceId, traceRevision: usable?.revision,
      interactionCount: usable?.spans.filter(span => typeof span.attributes.role === 'string').length ?? 0,
      results: result.results.filter(row => row.caseId === caseId).map(row => ({
        id: row.id, evaluator: row.evaluator.key, version: row.evaluator.version, score: row.score ?? null,
        summary: row.status === 'unscored' ? row.reason : undefined, evidence: row.evidence,
        humanScore: row.humanScore, humanReason: row.humanReason,
      })),
    };
  }

  async function preview(context: WorkspaceContext, experimentId: string, caseId: string, resultIds: string[]) {
    const selected = new Set(caseDiagnosisResultIds(resultIds));
    const target = await readCase(context, experimentId, caseId);
    const results = target.results.filter(row => selected.has(row.id)).sort((a, b) => a.id.localeCompare(b.id));
    if (results.length !== selected.size) {
      throw diagnosisError('CASE_DIAGNOSIS_RESULT_NOT_FOUND', 'not-found', 'A selected evaluation result is missing.');
    }
    const snapshot = { ...target, results };
    return { inputHash: fingerprint(snapshot), snapshot };
  }

  return {
    preview,
    async list(context, experimentId, caseId) {
      const target = await readCase(context, experimentId, caseId);
      return {
        candidates: target.results.filter(result => result.score !== null),
        runs: await records.listCaseRuns(context, { experimentId, caseId }),
      };
    },
    async start(context, experimentId, caseId, request) {
      const input = caseDiagnosisStartInput({ ...request }, request.key);
      if (input.background) {
        const previous = await records.findQueuedCaseRun?.(context, experimentId, caseId, input.key, input.expectedInputHash, input.resultIds);
        if (previous) return { id: previous.id, state: 'queued' };
      }
      const { inputHash, snapshot } = await preview(context, experimentId, caseId, input.resultIds);
      if (inputHash !== input.expectedInputHash) {
        throw diagnosisError('CASE_DIAGNOSIS_INPUT_CHANGED', 'conflict', 'The evidence changed. Preview it again.');
      }
      const storedSnapshot = { experimentId, caseId, inputHash, ...snapshot };
      if (Buffer.byteLength(JSON.stringify(storedSnapshot)) > 16 * 1024 ** 2) {
        throw diagnosisError('CASE_DIAGNOSIS_INPUT_TOO_LARGE', 'payload-too-large', 'The diagnosis input snapshot is too large.');
      }
      const { traceId, traceRevision } = snapshot;
      const evidence: DiagnosisInput['evidence'] = traceId && traceRevision ? [{
        traceId,
        artifact: (await observation.freeze(context, traceId, { revision: traceRevision },
          'case-diagnosis:' + fingerprint([experimentId, caseId, input.key, inputHash]))).artifact,
      }] : [];
      if (!evidence.length && !snapshot.artifacts?.length) {
        throw diagnosisError('CASE_DIAGNOSIS_TRACE_REQUIRED', 'conflict', 'The case requires a readable Trace or a recorded Benchmark artifact.');
      }
      if (input.background && records.queueCaseRun) {
        const { id } = await records.queueCaseRun(context, { evidence }, input.key, storedSnapshot);
        return { id, state: 'queued' };
      }
      const { id } = await records.startCaseRun(context, { evidence }, input.key, storedSnapshot);
      return { id, state: 'completed' };
    },
  };
}

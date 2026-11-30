import { createHash } from 'node:crypto';
import type { DiagnosisInput } from '../diagnosis-service';
import type { ExperimentManagementReader } from '../../evaluation/experiment-management-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationService } from '../../observation/trace-service';
import type { CaseDiagnosisReader, CaseDiagnosisRecords, CaseDiagnosisService, CaseDiagnosisTarget } from '../case-diagnosis-service';
import { diagnosisError } from '../diagnosis-input';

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
      input: item.input, actualOutput: item.actualOutput ?? '', referenceOutput: item.expectedOutput ?? null,
      traceId: item.traceId, traceRevision: usable?.revision,
      interactionCount: usable?.spans.filter(span => typeof span.attributes.role === 'string').length ?? 0,
      results: result.results.filter(row => row.caseId === caseId).map(row => ({
        id: row.id, evaluator: row.evaluator.key, version: row.evaluator.version, score: row.score ?? null,
      })),
    };
  }

  async function preview(context: WorkspaceContext, experimentId: string, caseId: string, resultIds: string[]) {
    const target = await readCase(context, experimentId, caseId);
    const selected = new Set(resultIds);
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
    async start(context, experimentId, caseId, input) {
      const { inputHash, snapshot } = await preview(context, experimentId, caseId, input.resultIds);
      if (inputHash !== input.expectedInputHash) {
        throw diagnosisError('CASE_DIAGNOSIS_INPUT_CHANGED', 'conflict', 'The evidence changed. Preview it again.');
      }
      const { traceId, traceRevision } = snapshot;
      const benchmarkSnapshot = benchmark?.matches(experimentId) ? snapshot : undefined;
      const evidence: DiagnosisInput['evidence'] = traceId && traceRevision ? [{
        traceId,
        artifact: (await observation.freeze(context, traceId, { revision: traceRevision },
          'case-diagnosis:' + fingerprint([experimentId, caseId, input.key, inputHash]))).artifact,
      }] : [];
      if (!evidence.length && !benchmarkSnapshot?.artifacts?.length) {
        throw diagnosisError('CASE_DIAGNOSIS_TRACE_REQUIRED', 'conflict', 'The case requires a readable Trace or a recorded Benchmark artifact.');
      }
      const { id } = await records.startCaseRun(context, { evidence }, input.key, {
        experimentId, caseId, inputHash, results: snapshot.results, benchmarkSnapshot,
      });
      return { id, state: 'completed' };
    },
  };
}

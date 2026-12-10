import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import type { CaseDiagnosisService, CaseDiagnosisTarget } from '../interfaces/case-diagnosis-service';
import type { DiagnosisService } from '../interfaces/diagnosis-service';

const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function caseDiagnosisError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

export function createCaseDiagnosisMock(options: {
  readCase(context: WorkspaceContext, experimentId: string, caseId: string): Promise<CaseDiagnosisTarget>;
  diagnosis: Pick<DiagnosisService, 'startRun' | 'getRun'>;
}): CaseDiagnosisService {
  const runs = new Map<string, Map<string, string>>();
  const scope = (context: WorkspaceContext, experimentId: string, caseId: string) =>
    JSON.stringify([context.projectId, context.workspaceId, context.principalId, experimentId, caseId]);

  async function preview(context: WorkspaceContext, experimentId: string, caseId: string, resultIds: string[]) {
    const target = await options.readCase(context, experimentId, caseId);
    const wanted = new Set(resultIds);
    const results = target.results.filter(row => wanted.has(row.id)).sort((left, right) => left.id.localeCompare(right.id));
    if (results.length !== wanted.size) throw caseDiagnosisError('CASE_DIAGNOSIS_RESULT_NOT_FOUND', 'not-found', 'A selected evaluation result is missing.');
    const snapshot = { ...target, results };
    return { inputHash: fingerprint(snapshot), snapshot, capability: { available: Boolean(snapshot.traceId), missingEvidence: snapshot.traceId ? [] : ['trace'] } };
  }

  return {
    preview,
    async list(context, experimentId, caseId) {
      const target = await options.readCase(context, experimentId, caseId);
      const records = runs.get(scope(context, experimentId, caseId));
      const entries = [...(records ?? [])].reverse();
      return { candidates: target.results.filter(result => result.score !== null), runs: await Promise.all(entries.map(async ([id, createdAt]) => ({
        id, createdAt, state: (await options.diagnosis.getRun(context, id)).state,
      }))) };
    },
    async start(context, experimentId, caseId, input) {
      const { inputHash, snapshot } = await preview(context, experimentId, caseId, input.resultIds);
      if (inputHash !== input.expectedInputHash) {
        throw caseDiagnosisError('CASE_DIAGNOSIS_INPUT_CHANGED', 'conflict', 'The evidence changed. Preview it again.');
      }
      const key = scope(context, experimentId, caseId);
      const { id } = await options.diagnosis.startRun(context, { evidence: [{
        artifact: { id: 'case-mock-' + inputHash, revision: '1', digest: 'sha256:' + inputHash }, traceId: snapshot.traceId,
      }] }, fingerprint([key, input.key]));
      let tracked = runs.get(key);
      if (!tracked) {
        tracked = new Map();
        runs.set(key, tracked);
      }
      if (!tracked.has(id)) tracked.set(id, new Date().toISOString());
      return { id, state: (await options.diagnosis.getRun(context, id)).state };
    },
  };
}

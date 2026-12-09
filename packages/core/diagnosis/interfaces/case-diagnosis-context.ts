import type { CaseDiagnosisSnapshot } from './case-diagnosis-service';
import type { DiagnosisContextSnapshot, DiagnosisRun } from './diagnosis-service';

export const caseDiagnosisContextSchema = { type: 'experiment-case', version: '1' } as const;

/** Only the source adapter builds this snapshot; consumers opt into its versioned contract. */
export function caseDiagnosisContext(snapshot: CaseDiagnosisSnapshot): DiagnosisContextSnapshot {
  return { schema: caseDiagnosisContextSchema, value: JSON.parse(JSON.stringify(snapshot)) };
}

export function readCaseDiagnosisContext(run: Pick<DiagnosisRun, 'contexts'>): CaseDiagnosisSnapshot | undefined {
  const context = run.contexts?.find(item => item.schema.type === caseDiagnosisContextSchema.type && item.schema.version === caseDiagnosisContextSchema.version);
  if (!context) return undefined;
  const value = context.value;
  if (typeof value.experimentId !== 'string' || typeof value.caseId !== 'string' || typeof value.inputHash !== 'string' ||
      typeof value.input !== 'string' || typeof value.actualOutput !== 'string' ||
      !(value.referenceOutput === null || typeof value.referenceOutput === 'string') ||
      typeof value.interactionCount !== 'number' || !Array.isArray(value.results) ||
      value.results.some(result => !result || Array.isArray(result) || typeof result !== 'object' || typeof result.id !== 'string' || typeof result.evaluator !== 'string' || !(result.score === null || typeof result.score === 'number'))) return undefined;
  return value as unknown as CaseDiagnosisSnapshot;
}

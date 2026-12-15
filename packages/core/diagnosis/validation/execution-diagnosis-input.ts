import type { TraceDiagnosisSubmission } from '../interfaces/trace-diagnosis-run-service';
import { diagnosisError, diagnosisIdentifier, diagnosisInput, diagnosisObject } from './diagnosis-input';

export function traceDiagnosisSubmission(value: unknown): TraceDiagnosisSubmission {
  const body = diagnosisObject(value);
  if (Object.keys(body).some(key => !['executionId','anchors','evidence','analyzer'].includes(key)))
    throw diagnosisError('TRACE_DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Unsupported diagnosis input fields.');
  const executionId = body.executionId === undefined ? undefined : diagnosisIdentifier(body.executionId, 'execution ID');
  const anchors = body.anchors ?? [];
  if (!Array.isArray(anchors) || anchors.length > 100 || !anchors.every(i => Number.isSafeInteger(i) && i >= 0))
    throw diagnosisError('TRACE_DIAGNOSIS_ANCHOR_INVALID', 'invalid-input', 'Submit valid nonnegative diagnosis step indices.');
  const input = (body.evidence === undefined || executionId && Array.isArray(body.evidence) && body.evidence.length === 0) ? { evidence: [], ...(body.analyzer !== undefined && { analyzer: { key: diagnosisIdentifier(diagnosisObject(body.analyzer).key, 'analyzer key'), version: diagnosisIdentifier(diagnosisObject(body.analyzer).version, 'analyzer version') } }) } : diagnosisInput({ evidence: body.evidence, ...(body.analyzer !== undefined && { analyzer: body.analyzer }) });
  if (!executionId && !input.evidence.length) throw diagnosisError('TRACE_DIAGNOSIS_TRACE_REQUIRED', 'invalid-input', 'Select an execution or frozen Trace.');
  return { ...input, executionId, anchors: [...new Set<number>(anchors)] };
}
export function traceDiagnosisKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(value) || value.includes(','))
    throw diagnosisError('TRACE_DIAGNOSIS_INVALID_IDEMPOTENCY_KEY', 'invalid-input', 'Submit a valid Idempotency-Key header.');
  return value;
}

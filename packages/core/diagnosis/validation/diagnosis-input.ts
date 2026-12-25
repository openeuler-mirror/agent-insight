import type { DiagnosisInput, DiagnosisQuestion } from '../interfaces/diagnosis-service';
import type { CaseDiagnosisStartInput } from '../interfaces/case-diagnosis-service';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';

export function diagnosisError(code: string, category: ErrorCategory, safeMessage: string, retryable = false) {
  return new ApplicationError({ code, category, safeMessage, retryable });
}

function invalid(message: string) {
  return diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', message);
}

export function diagnosisObject(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Submit a JSON object.');
  return value as Record<string, unknown>;
}

export function diagnosisIdentifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) {
    throw invalid('Invalid ' + label + '.');
  }
  return value;
}

function fields(value: unknown, allowed: readonly string[]) {
  const body = diagnosisObject(value);
  if (Object.keys(body).some(key => !allowed.includes(key))) throw invalid('The request contains unsupported fields.');
  return body;
}

export function diagnosisInput(value: unknown): DiagnosisInput {
  const body = fields(value, ['evidence', 'analyzer']);
  if (!Array.isArray(body.evidence) || !body.evidence.length || body.evidence.length > 100) {
    throw invalid('Submit between 1 and 100 evidence references.');
  }
  const evidence = body.evidence.map(item => {
    const source = fields(item, ['artifact', 'traceId', 'kind', 'schema', 'role']);
    const schema = source.schema === undefined ? undefined : fields(source.schema, ['type', 'version']);
    if (source.role !== undefined && source.role !== 'primary' && source.role !== 'context') throw invalid('Invalid evidence role.');
    const asset = fields(source.artifact, ['id', 'revision', 'digest', 'sizeBytes']);
    if (asset.sizeBytes !== undefined && (typeof asset.sizeBytes !== 'number' || !Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes <= 0 || asset.sizeBytes > 64 * 1024 ** 2)) throw invalid('Invalid artifact size.');
    return {
      ...(schema && { schema: { type: diagnosisIdentifier(schema.type, 'evidence schema'), version: diagnosisIdentifier(schema.version, 'evidence version') } }),
      ...(source.role !== undefined && { role: source.role as 'primary' | 'context' }),
      ...(source.kind !== undefined && { kind: diagnosisIdentifier(source.kind, 'evidence kind') }),
      artifact: {
        id: diagnosisIdentifier(asset.id, 'artifact ID'),
        revision: diagnosisIdentifier(asset.revision, 'artifact revision'),
        digest: diagnosisIdentifier(asset.digest, 'artifact digest'),
        ...(asset.sizeBytes !== undefined && { sizeBytes: asset.sizeBytes as number }),
      },
      ...(source.traceId !== undefined && { traceId: diagnosisIdentifier(source.traceId, 'Trace ID') }),
    };
  });
  if (body.analyzer === undefined) return { evidence };
  const analyzer = fields(body.analyzer, ['key', 'version']);
  return { evidence, analyzer: {
    key: diagnosisIdentifier(analyzer.key, 'analyzer key'),
    version: diagnosisIdentifier(analyzer.version, 'analyzer version'),
  } };
}

export function diagnosisSessionInput(value: unknown) {
  const body = fields(value, ['executionId', 'runtimeSessionId', 'action']);
  if (body.runtimeSessionId !== undefined) {
    throw diagnosisError('DIAGNOSIS_RUNTIME_SESSION_FORBIDDEN', 'forbidden', 'The project credential cannot set a runtime session ID.');
  }
  if (body.action !== undefined && body.action !== 'new') throw invalid('The diagnosis session action must be new.');
  return { executionId: diagnosisIdentifier(body.executionId, 'execution ID'), newSession: body.action === 'new' };
}

export function diagnosisQuestion(value: unknown): DiagnosisQuestion {
  const body = fields(value, ['executionId', 'sessionId', 'message', 'spanIds']);
  if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 20_000) {
    throw invalid('Submit a message between 1 and 20000 characters.');
  }
  let spanIds: string[] | undefined;
  if (body.spanIds !== undefined) {
    if (!Array.isArray(body.spanIds) || body.spanIds.length > 100) throw invalid('At most 100 Span references are allowed.');
    spanIds = body.spanIds.map(value => diagnosisIdentifier(value, 'Span ID'));
    if (new Set(spanIds).size !== spanIds.length) throw invalid('Span references must be distinct.');
  }
  return {
    executionId: diagnosisIdentifier(body.executionId, 'execution ID'),
    sessionId: body.sessionId === undefined ? undefined : diagnosisIdentifier(body.sessionId, 'session ID'),
    message: body.message,
    spanIds,
  };
}

export function invalidCaseDiagnosis() {
  return diagnosisError('CASE_DIAGNOSIS_INVALID', 'invalid-input', 'Invalid case diagnosis request.');
}

export function caseDiagnosisResultIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 30 ||
      !value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256) ||
      new Set(value).size !== value.length) throw invalidCaseDiagnosis();
  return value;
}

export function caseDiagnosisStartInput(value: Record<string, unknown>, key: unknown): CaseDiagnosisStartInput {
  const { expectedInputHash, background, review } = value;
  if (typeof key !== 'string' || !/^[!-~]{1,128}$/.test(key) ||
      typeof expectedInputHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedInputHash) ||
      (review !== undefined && review !== 'team-evidence') ||
      (background !== undefined && typeof background !== 'boolean')) throw invalidCaseDiagnosis();
  return { resultIds: caseDiagnosisResultIds(value.resultIds), expectedInputHash, key, background, review };
}

export function caseDiagnosisRequest(value: unknown, key: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidCaseDiagnosis();
  const body = value as Record<string, unknown>;
  const allowed = body.preview === true ? ['resultIds', 'preview'] : ['resultIds', 'expectedInputHash', 'background', 'review'];
  if (Object.keys(body).some(field => !allowed.includes(field))) throw invalidCaseDiagnosis();
  return body.preview === true
    ? { kind: 'preview' as const, resultIds: caseDiagnosisResultIds(body.resultIds) }
    : { kind: 'start' as const, input: caseDiagnosisStartInput(body, key) };
}

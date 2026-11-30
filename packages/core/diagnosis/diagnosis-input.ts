import type { DiagnosisInput, DiagnosisQuestion } from './diagnosis-service';
import type { ErrorCategory } from '../foundation/common/errors/error-code';
import { ApplicationError } from '../foundation/common/errors/runtime';

export function diagnosisError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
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
    const source = fields(item, ['artifact', 'traceId']);
    const asset = fields(source.artifact, ['id', 'revision', 'digest']);
    return {
      artifact: {
        id: diagnosisIdentifier(asset.id, 'artifact ID'),
        revision: diagnosisIdentifier(asset.revision, 'artifact revision'),
        digest: diagnosisIdentifier(asset.digest, 'artifact digest'),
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
  const body = fields(value, ['executionId', 'runtimeSessionId']);
  if (body.runtimeSessionId !== undefined) {
    throw diagnosisError('DIAGNOSIS_RUNTIME_SESSION_FORBIDDEN', 'forbidden', 'The project credential cannot set a runtime session ID.');
  }
  return diagnosisIdentifier(body.executionId, 'execution ID');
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

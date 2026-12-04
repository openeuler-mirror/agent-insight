import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { DatasetField, DatasetValue } from '../interfaces/dataset-service';
import type { DatasetBackflowRequest, DatasetBackflowTarget, EvaluationJobSpec, TraceBackflowSource, TraceSource } from '../interfaces/evaluation-requests-service';

export function requestError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

export function invalidEvaluationRequest() {
  return requestError('EVALUATION_REQUEST_INVALID', 'invalid-input', '评测请求字段有误。');
}

export function requestObject(value: unknown, fields?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (fields && Object.keys(value).some(key => !fields.includes(key)))) throw invalidEvaluationRequest();
  return value as Record<string, unknown>;
}

export function requestText(value: unknown, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw invalidEvaluationRequest();
  return value;
}

export function requestItems(value: unknown, min: number, max: number): readonly unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw invalidEvaluationRequest();
  return value;
}

export function evaluationOperationKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[!-~]{8,128}$/.test(value) || value.includes(',')) throw invalidEvaluationRequest();
  return value;
}

function matching(value: unknown, format: RegExp) {
  if (typeof value !== 'string' || !format.test(value)) throw invalidEvaluationRequest();
  return value;
}

export function evaluationTraceId(value: unknown): string {
  return matching(value, /^[0-9a-f]{32}$/);
}

export function parseEvaluationTraceSource(value: unknown): TraceSource {
  const record = requestObject(value, ['traceId', 'revision']);
  return { traceId: evaluationTraceId(record.traceId),
    ...(record.revision !== undefined && { revision: matching(record.revision, /^[0-9a-f]{64}$/) }) };
}

export function parseTraceBackflowSource(value: unknown): TraceBackflowSource {
  const { spanId, ...source } = requestObject(value, ['traceId', 'revision', 'spanId']);
  return { ...parseEvaluationTraceSource(source), ...(spanId !== undefined && { spanId: matching(spanId, /^[0-9a-f]{16}$/) }) };
}

function parseField(value: unknown): DatasetField {
  const row = requestObject(value, ['key', 'label', 'type']);
  const { type } = row;
  if (type !== 'text' && type !== 'number' && type !== 'boolean' && type !== 'json') throw invalidEvaluationRequest();
  return { key: requestText(row.key, 80), label: requestText(row.label, 80), type };
}

function parseBackflowTarget(value: unknown): DatasetBackflowTarget {
  const input = requestObject(value);
  if (input.mode === 'new') {
    requestObject(value, ['mode', 'name', 'description', 'fields']);
    if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 2000)) {
      throw invalidEvaluationRequest();
    }
    return { mode: 'new', name: requestText(input.name, 100), description: input.description,
      fields: requestItems(input.fields, 1, 50).map(parseField) };
  }
  if (input.mode !== 'existing') throw invalidEvaluationRequest();
  requestObject(value, ['mode', 'datasetId', 'revision', 'newFields']);
  return { mode: 'existing', datasetId: requestText(input.datasetId), revision: matching(input.revision, /^[1-9][0-9]{0,18}$/),
    newFields: input.newFields === undefined ? undefined : requestItems(input.newFields, 0, 50).map(parseField) };
}

export function parseBackflow(value: unknown): DatasetBackflowRequest {
  const body = requestObject(value, ['target', 'cases', 'fieldMappings']);
  return {
    target: parseBackflowTarget(body.target),
    cases: requestItems(body.cases, 1, 100).map(item => {
      const row = requestObject(item, ['source', 'values']);
      const source = parseTraceBackflowSource(row.source);
      if (!source.revision) throw invalidEvaluationRequest();
      return { source: { ...source, revision: source.revision }, values: requestObject(row.values) as Record<string, DatasetValue> };
    }),
    fieldMappings: requestItems(body.fieldMappings, 0, 50).map(value => {
      const row = requestObject(value, ['key', 'source']);
      const source = row.source;
      if (source !== 'input' && source !== 'output' && source !== 'trace' && source !== 'none') throw invalidEvaluationRequest();
      return { key: requestText(row.key), source };
    }),
  };
}

function asset(value: unknown) {
  const row = requestObject(value, ['id', 'revision', 'digest']);
  return { id: requestText(row.id), revision: requestText(row.revision), digest: matching(row.digest, /^sha256:[0-9a-f]{64}$/) };
}

export function parseEvaluationJob(value: unknown): EvaluationJobSpec {
  const input = requestObject(value);
  if (input.mode === 'trace_rejudge') {
    requestObject(value, ['mode', 'trace']);
    return { mode: input.mode, trace: parseEvaluationTraceSource(input.trace) };
  }
  if (input.mode !== 'score_only' && input.mode !== 'execute_then_score') throw invalidEvaluationRequest();
  requestObject(value, ['mode', 'dataset', 'evaluators', input.mode === 'score_only' ? 'evidence' : 'executionTarget']);
  const dataset = asset(input.dataset);
  const evaluators = requestItems(input.evaluators, 1, 50).map(value => {
    const row = requestObject(value, ['key', 'version', 'config']);
    return { key: requestText(row.key), version: requestText(row.version),
      ...(row.config !== undefined && { config: asset(row.config) }) };
  });
  if (new Set(evaluators.map(({key,version}) => JSON.stringify([key,version]))).size !== evaluators.length) {
    throw invalidEvaluationRequest();
  }
  if (input.mode === 'execute_then_score') return { mode: input.mode, dataset, evaluators, executionTarget: requestText(input.executionTarget) };
  const evidence = requestItems(input.evidence, 1, 2000).map(value => {
    const row = requestObject(value, ['caseId', 'evidence']);
    const source = requestObject(row.evidence, ['traceId', 'artifact']);
    return { caseId: requestText(row.caseId), evidence: {
      artifact: asset(source.artifact), ...(source.traceId !== undefined && { traceId: evaluationTraceId(source.traceId) }),
    } };
  });
  if (new Set(evidence.map(row => row.caseId)).size !== evidence.length) throw invalidEvaluationRequest();
  return { mode: input.mode, dataset, evaluators, evidence };
}

export function parseEvaluationScores(value: unknown) {
  const body = requestObject(value, ['scores']);
  const entries = Object.entries(requestObject(body.scores));
  if (!entries.length) throw invalidEvaluationRequest();
  return Object.fromEntries(entries.map(([name, value]) => {
    const score = typeof value === 'string' && /^-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/.test(value) ? Number(value) : value;
    if (typeof score !== 'number' || !Number.isFinite(score)) throw invalidEvaluationRequest();
    return [requestText(name), score];
  }));
}

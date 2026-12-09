import { benchmarkBoolean, benchmarkError, benchmarkObject, benchmarkString } from './benchmark-input';
import {
  benchmarkEvaluationStages, benchmarkExecutionStages,
  type BenchmarkArtifactUpload, type BenchmarkCallbackKind, type BenchmarkCallbackProgress,
  type BenchmarkEvaluationCompletion, type BenchmarkExecutionCompletion,
} from '../interfaces/benchmark-service';
import type { DatasetValue } from '../interfaces/dataset-service';

const digestPattern = /^sha256:[0-9a-f]{64}$/;

function invalid(field: string) {
  return benchmarkError('BENCHMARK_CALLBACK_INVALID', 'invalid-input', 'Invalid Benchmark callback field: ' + field);
}

function fields(raw: unknown, field: string, allowed: readonly string[]) {
  const input = benchmarkObject(raw, field);
  if (Object.keys(input).some(key => !allowed.includes(key))) throw invalid(field);
  return input;
}

function enumValue<const Options extends readonly string[]>(value: unknown, field: string, allowed: Options): Options[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) throw invalid(field);
  return value;
}

function date(value: unknown, field: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw invalid(field);
  return value;
}

function optionalText(value: unknown, field: string) {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length > 4_096) throw invalid(field);
  return value;
}

function digest(value: unknown) {
  const text = benchmarkString(value, 'sha256');
  if (!digestPattern.test(text)) throw invalid('sha256');
  return text;
}

function jsonValue(value: unknown, field: string, depth = 0): DatasetValue {
  if (depth > 32) throw invalid(field);
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => jsonValue(item, field, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonValue(item, field, depth + 1)]));
  }
  throw invalid(field);
}

function failure(raw: unknown, evaluation: boolean) {
  if (raw === undefined) return;
  const value = fields(raw, 'error', evaluation ? ['code', 'message', 'retryable'] : ['code', 'message']);
  const message = optionalText(value.message, 'error.message');
  if (message === undefined) throw invalid('error.message');
  return { code: benchmarkString(value.code, 'error.code'), message,
    ...(evaluation && { retryable: benchmarkBoolean(value.retryable, 'error.retryable') }) };
}

export function parseBenchmarkCallbackProgress(raw: unknown, kind: BenchmarkCallbackKind): BenchmarkCallbackProgress {
  const value = fields(raw, 'body', ['kind', 'stage', 'occurredAt', 'progress']);
  if (value.kind !== kind) throw invalid('kind');
  const occurredAt = date(value.occurredAt, 'occurredAt');
  const progress = value.progress === undefined ? undefined : fields(value.progress, 'progress', kind === 'execution'
    ? ['message', 'elapsedSeconds', 'traceId', 'harborTraceStatus', 'stageStartedAt', 'stageDeadlineAt'] : ['message', 'elapsedSeconds']);
  const elapsed = progress?.elapsedSeconds;
  if (elapsed !== undefined && (typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0)) {
    throw invalid('progress.elapsedSeconds');
  }
  const metadata = progress && { elapsedSeconds: elapsed, message: optionalText(progress.message, 'progress.message') };
  if (kind === 'evaluation') {
    return { kind, stage: enumValue(value.stage, 'stage', benchmarkEvaluationStages), occurredAt, progress: metadata };
  }
  const harborTraceStatus = progress?.harborTraceStatus === undefined ? undefined :
    enumValue(progress.harborTraceStatus, 'progress.harborTraceStatus', ['accepted', 'upload_failed']);
  if (harborTraceStatus === 'accepted' && (typeof progress?.traceId !== 'string' || !/^[a-f0-9]{32}$/.test(progress.traceId)) ||
      harborTraceStatus === 'upload_failed' && progress?.traceId !== undefined) throw invalid('progress.traceId');
  return { kind, stage: enumValue(value.stage, 'stage', benchmarkExecutionStages), occurredAt, progress: metadata && {
    ...metadata, traceId: progress?.traceId === undefined ? undefined : benchmarkString(progress.traceId, 'progress.traceId'),
    ...(harborTraceStatus && { harborTraceStatus }),
    stageStartedAt: progress?.stageStartedAt === undefined ? undefined : date(progress.stageStartedAt, 'progress.stageStartedAt'),
    stageDeadlineAt: progress?.stageDeadlineAt === undefined ? undefined : date(progress.stageDeadlineAt, 'progress.stageDeadlineAt'),
  } };
}

export function parseBenchmarkExecutionCompletion(raw: unknown): BenchmarkExecutionCompletion {
  const value = fields(raw, 'body', ['kind', 'status', 'artifacts', 'runFacts', 'cleanup', 'error']);
  if (value.kind !== 'execution') throw invalid('kind');
  const status = enumValue(value.status, 'status', ['succeeded', 'failed']);
  if (!Array.isArray(value.artifacts) || value.artifacts.length > 32) throw invalid('artifacts');
  const artifacts = value.artifacts.map(rawArtifact => {
    const artifact = fields(rawArtifact, 'artifacts', ['artifactId', 'name', 'sha256']);
    return { artifactId: benchmarkString(artifact.artifactId, 'artifactId'), name: benchmarkString(artifact.name, 'name'),
      sha256: digest(artifact.sha256) };
  });
  if (new Set(artifacts.map(item => item.artifactId)).size !== artifacts.length) throw invalid('artifacts');
  const runFacts = jsonValue(benchmarkObject(value.runFacts, 'runFacts'), 'runFacts') as Record<string, DatasetValue>;
  if (runFacts.traceId !== undefined) benchmarkString(runFacts.traceId, 'runFacts.traceId');
  const cleanup = jsonValue(benchmarkObject(value.cleanup, 'cleanup'), 'cleanup') as Record<string, DatasetValue>;
  const error = failure(value.error, false);
  if (status === 'succeeded' && error) throw invalid('error');
  return { kind: 'execution', status, artifacts, runFacts, cleanup, error };
}

export function parseBenchmarkEvaluationCompletion(raw: unknown): BenchmarkEvaluationCompletion {
  const value = fields(raw, 'body', ['status', 'rawResult', 'evidenceArtifactIds', 'runtimeFacts', 'cleanup', 'error']);
  const status = enumValue(value.status, 'status', ['completed', 'submission_invalid', 'failed']);
  if (!Array.isArray(value.evidenceArtifactIds) || value.evidenceArtifactIds.length > 32) throw invalid('evidenceArtifactIds');
  const ids = value.evidenceArtifactIds.map(id => benchmarkString(id, 'evidenceArtifactIds'));
  if (new Set(ids).size !== ids.length) throw invalid('evidenceArtifactIds');
  const error = failure(value.error, true);
  if (status === 'completed' ? error !== undefined : error === undefined) throw invalid('error');
  return { status, rawResult: jsonValue(value.rawResult, 'rawResult'), evidenceArtifactIds: ids,
    runtimeFacts: jsonValue(value.runtimeFacts, 'runtimeFacts'), cleanup: jsonValue(value.cleanup, 'cleanup'),
    error: error?.retryable === undefined ? undefined : { ...error, retryable: error.retryable } };
}

export function parseBenchmarkArtifactUpload(
  raw: unknown, kind: BenchmarkCallbackKind, file: { name: string; mediaType: string; bytes: Uint8Array },
): BenchmarkArtifactUpload {
  const value = fields(raw, 'metadata', kind === 'execution'
    ? ['runId', 'sha256', 'name', 'mediaType'] : ['evaluationId', 'sha256', 'name', 'mediaType', 'kind']);
  const name = benchmarkString(value.name ?? file.name, 'name', 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..') ||
      (kind === 'execution' && name.includes('/'))) throw invalid('name');
  const mediaType = benchmarkString(value.mediaType ?? (file.mediaType || 'application/octet-stream'), 'mediaType', 128);
  if (!/^[\w!#$&.+^_-]+\/[\w!#$&.+^_-]+$/.test(mediaType)) throw invalid('mediaType');
  const evidenceKind = kind === 'evaluation' ? benchmarkString(value.kind, 'kind', 64) : undefined;
  if (evidenceKind !== undefined && !/^[a-z][a-z0-9._-]*$/.test(evidenceKind)) throw invalid('kind');
  return {
    resourceId: kind === 'execution' ? benchmarkString(value.runId, 'runId') :
      value.evaluationId === undefined ? undefined : benchmarkString(value.evaluationId, 'evaluationId'),
    name, mediaType, kind: evidenceKind, sha256: digest(value.sha256), bytes: file.bytes,
  };
}

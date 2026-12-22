import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import {
  benchmarkError, benchmarkInteger, benchmarkObject, benchmarkString, parseBenchmarkEnvironment,
  parseBenchmarkPreparation, parseSkillBenchmarkGeneration,
} from '../../../../../packages/core/evaluation/validation/benchmark-input';
import {
  parseBenchmarkArtifactUpload, parseBenchmarkCallbackProgress, parseBenchmarkEvaluationCompletion, parseBenchmarkExecutionCompletion,
} from '../../../../../packages/core/evaluation/validation/benchmark-callback-input';
import type { BenchmarkArtifactAdmission, BenchmarkCallbackContext, BenchmarkCallbackKind, BenchmarkCallbackService } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import { benchmarkCaseStates, type BenchmarkArtifactContent, type BenchmarkReportFilter, type BenchmarkService } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';
import type { ArtifactUploadAdmission } from '../foundation/storage/artifact-upload';
import { maximumHarborTrialBytes, type HarborJobResult } from '../../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { harborTrialArtifactName } from '../../../../../packages/core/evaluation/interfaces/harbor-benchmark';
import { parseExperimentRetryKey } from '../../../../../packages/core/evaluation/validation/experiment-input';

const credential = (req: IncomingMessage) =>
  typeof req.headers.authorization === 'string' ? /^Bearer ([^\s]+)$/i.exec(req.headers.authorization)?.[1] : undefined;

export const parseBenchmarkDeviceProgress = (input: unknown) => parseBenchmarkCallbackProgress(input, 'execution');
export const parseBenchmarkDeviceResult = parseBenchmarkExecutionCompletion;
export function parseHarborJobResult(input: unknown): HarborJobResult | undefined {
  if (!input || typeof input !== 'object' || !('kind' in input) || input.kind !== 'harbor-job') return;
  const status = 'status' in input ? input.status : undefined;
  if (status !== 'succeeded' && status !== 'failed' && status !== 'cancelled' && status !== 'interrupted') {
    throw benchmarkError('HARBOR_JOB_RESULT_INVALID', 'invalid-input', 'Invalid Harbor Job result.');
  }
  const issue = 'issue' in input ? input.issue : undefined;
  if (issue !== undefined && (status !== 'failed' || typeof issue !== 'string' || !/^DEVICE_HARBOR_[A-Z0-9_]{1,64}$/.test(issue))) {
    throw benchmarkError('HARBOR_JOB_RESULT_INVALID', 'invalid-input', 'Invalid Harbor Job failure code.');
  }
  return { kind: 'harbor-job', status, ...(issue && { issue }) };
}

export function benchmarkArtifactAdmissions(upload?: BenchmarkArtifactAdmission) {
  const registrations = new Map<string, ArtifactUploadAdmission>();
  if (!upload) return registrations;
  for (const kind of ['execution', 'evaluation'] as const) {
    registrations.set('benchmark.' + kind, {
      maximumBytes: (file, token) => kind === 'execution' && file.name === harborTrialArtifactName && token?.startsWith('harbor.')
        ? maximumHarborTrialBytes : undefined,
      async prepare({ projectId, credential, resourceId, requestId, file, kind: evidenceKind }) {
        const context = await upload.authenticate({ projectId, credential, resourceId, kind });
        return upload.prepareUpload({ ...context, requestId }, file, evidenceKind);
      },
    });
  }
  return registrations;
}

function identifier(value: string, key: string) {
  try {
    return benchmarkString(decodeURIComponent(value), key);
  } catch (cause) {
    if (!(cause instanceof URIError)) throw cause;
    throw benchmarkError('BENCHMARK_INVALID_INPUT', 'invalid-input', 'Invalid Benchmark ' + key);
  }
}

async function readBody(req: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  const bytes = await readJsonPayload(req, maxBodyBytes, {
    unsupportedMedia: () => benchmarkError('BENCHMARK_UNSUPPORTED_MEDIA', 'unsupported-media', 'Submit uncompressed JSON.'),
    tooLarge: () => benchmarkError('BENCHMARK_PAYLOAD_TOO_LARGE', 'payload-too-large', 'Benchmark request exceeds the accepted size.'),
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw benchmarkError('BENCHMARK_INVALID_JSON', 'invalid-input', 'Invalid Benchmark JSON.');
  }
}

function page(query: URLSearchParams, field: string, max: number) {
  const value = query.get(field);
  if (value === null) return undefined;
  if (!/^\d+$/.test(value)) return benchmarkInteger(NaN, field, 1, max);
  return benchmarkInteger(Number(value), field, 1, max);
}

function reportFilter(query: URLSearchParams): BenchmarkReportFilter {
  const statusText = query.get('status');
  const status = statusText === null ? undefined : benchmarkCaseStates.find(item => item === statusText);
  const verdictText = query.get('verdict');
  const verdict = verdictText === null ? undefined : (['pass', 'warn', 'fail', 'unknown'] as const).find(item => item === verdictText);
  const caseId = query.get('caseId');
  const condition = query.get('condition');
  const reliabilityClass = query.get('class');
  if ((statusText !== null && !status) || (verdictText !== null && !verdict)) {
    throw benchmarkError('BENCHMARK_INVALID_FILTER', 'invalid-input', 'Invalid Benchmark report status or verdict.');
  }
  return { status, verdict, page: page(query, 'page', 1_000_000), pageSize: page(query, 'pageSize', 100),
    caseId: caseId === null ? undefined : benchmarkString(caseId, 'caseId'),
    condition: condition === null ? undefined : benchmarkString(condition, 'condition'),
    class: reliabilityClass === null ? undefined : benchmarkString(reliabilityClass, 'class') };
}

function sendArtifact(res: ServerResponse, { artifact, bytes }: BenchmarkArtifactContent) {
  const filename = encodeURIComponent(artifact.name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
  res.writeHead(200, {
    'Content-Type': artifact.mediaType, 'Content-Length': artifact.sizeBytes, 'Cache-Control': 'private, no-store',
    'Content-Disposition': "attachment; filename*=UTF-8''" + filename, 'ETag': '"' + artifact.sha256 + '"',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(Buffer.from(bytes));
}

async function uploadBody(req: IncomingMessage, maxBytes: number, context: BenchmarkCallbackContext) {
  const contentType = req.headers['content-type'] ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType) ||
      (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
    throw benchmarkError('BENCHMARK_UNSUPPORTED_MEDIA', 'unsupported-media', 'Submit uncompressed multipart form data.');
  }
  const tooLarge = () => benchmarkError('BENCHMARK_PAYLOAD_TOO_LARGE', 'payload-too-large', 'Benchmark upload exceeds the accepted size.');
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += Buffer.byteLength(chunk);
    if (length > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }

  const malformed = () => benchmarkError('BENCHMARK_MULTIPART_INVALID', 'invalid-input', 'Provide one metadata field and one artifact file.');
  let form: FormData;
  try {
    form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': contentType } }).formData();
  } catch {
    throw malformed();
  }
  const [metadata] = form.getAll('metadata');
  const [file] = form.getAll('file');
  let fields = 0;
  form.forEach(() => fields++);
  if (fields !== 2 || typeof metadata !== 'string' || metadata.length > 16_384 || !file || typeof file === 'string') {
    throw malformed();
  }
  let data: unknown;
  try {
    data = JSON.parse(metadata) as unknown;
  } catch {
    throw malformed();
  }
  return parseBenchmarkArtifactUpload(data, context.kind, {
    name: file.name, mediaType: file.type, bytes: new Uint8Array(await file.arrayBuffer()),
  });
}

async function handleCallback(
  callbacks: BenchmarkCallbackService, req: IncomingMessage, res: ServerResponse, projectId: string, path: string, maxBodyBytes: number,
) {
  const match = /^benchmark\/(runs|evaluations)\/([^/]+)\/(progress|complete|artifacts)$/.exec(path);
  const executionUpload = path === 'benchmark/artifacts';
  if (!executionUpload && (!match || (match[1] === 'runs' && match[3] === 'artifacts'))) return false;
  const kind: BenchmarkCallbackKind = match?.[1] === 'evaluations' ? 'evaluation' : 'execution';
  const context = await callbacks.authenticate({ projectId, kind, credential: credential(req),
    resourceId: match ? identifier(match[2], 'resourceId') : undefined });
  if (executionUpload || match?.[3] === 'artifacts') {
    const upload = await uploadBody(req, Math.min(maxBodyBytes, 16 * 1024 ** 2 + 65_536), context);
    json(res, 201, await callbacks.upload(context, upload));
  } else {
    const body = await readBody(req, maxBodyBytes);
    const result = match?.[3] === 'progress'
      ? await callbacks.progress(context, parseBenchmarkCallbackProgress(body, kind))
      : kind === 'execution'
        ? await callbacks.completeExecution(context, parseBenchmarkExecutionCompletion(body))
        : await callbacks.completeEvaluation(context, parseBenchmarkEvaluationCompletion(body));
    json(res, 200, result);
  }
  return true;
}

export function createSkillBenchmarkGenerationController(generate: BenchmarkService['generateSkillSamples'],
  authorize: ProjectRequest, maxBodyBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/skills\/([^/]+)\/benchmark-generate$/.exec(url.pathname);
    if (req.method !== 'POST' || !match) return false;
    const context = await authorize(req, match[1], requestId);
    json(res, 200, await generate(context, identifier(match[2], 'name'),
      parseSkillBenchmarkGeneration(await readBody(req, maxBodyBytes))));
    return true;
  };
}

export function createBenchmarkController(
  benchmark: BenchmarkService, authorize: ProjectRequest, maxBodyBytes = 4 * 1024 ** 2,
  harbor?: {
    downloadHarborJob(projectId: string, id: string, credential?: string): Promise<{ sizeBytes: number; content: AsyncIterable<Uint8Array> }>;
    retryHarborCase(context: Awaited<ReturnType<ProjectRequest>>, experimentId: string, caseId: string, key: string): Promise<{ id: string; state: 'queued' }>;
    retryHarborResult(context: Awaited<ReturnType<ProjectRequest>>, experimentId: string, resultId: string, key: string): Promise<{ id: string; state: 'queued' }>;
  },
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const query = url.searchParams;
    if (req.method === 'GET' && url.pathname === '/v1/platform/execution-targets') {
      const context = await authorize(req, benchmarkString(query.get('projectId'), 'projectId'), requestId);
      json(res, 200, await benchmark.targets(context, benchmarkString(query.get('datasetId'), 'datasetId'), benchmarkString(query.get('revision'), 'revision')));
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/v1/platform/reliability/fault-modes') {
      const context = await authorize(req, benchmarkString(query.get('projectId'), 'projectId'), requestId);
      const platform = query.get('platform');
      json(res, 200, await benchmark.faultModes(context, platform === null ? undefined : benchmarkString(platform, 'platform')));
      return true;
    }

    const route = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(.+)$/.exec(url.pathname);
    if (!route) return false;
    const [, projectId, path] = route;
    const submission = /^benchmark\/evaluations\/([^/]+)\/submissions\/([^/]+)\/content$/.exec(path);
    if (req.method === 'GET' && submission && benchmark.callbacks?.download) {
      const context = await benchmark.callbacks.authenticate({ projectId, kind: 'evaluation', credential: credential(req),
        resourceId: identifier(submission[1], 'evaluationId') });
      sendArtifact(res, await benchmark.callbacks.download(context, identifier(submission[2], 'artifactId')));
      return true;
    }
    if (req.method === 'POST' && benchmark.callbacks &&
        await handleCallback(benchmark.callbacks, req, res, projectId, path, maxBodyBytes)) return true;

    if (req.method === 'POST' && path === 'experiments/environment-preparations') {
      const context = await authorize(req, projectId, requestId);
      json(res, 202, await benchmark.prepare(context, parseBenchmarkPreparation(await readBody(req, maxBodyBytes))));
      return true;
    }

    const preparation = /^experiments\/environment-preparations\/([^/]+)$/.exec(path);
    if (preparation && req.method === 'GET') {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, await benchmark.preparation(context, identifier(preparation[1], 'taskId')));
      return true;
    }

    if (req.method === 'GET' && path === 'benchmark/reliability/catalog') {
      const context = await authorize(req, projectId, requestId);
      if (!benchmark.reliabilityCatalog) {
        throw benchmarkError('RELIABILITY_CATALOG_UNAVAILABLE', 'unavailable', 'Harbor reliability catalog is unavailable.', true);
      }
      json(res, 200, await benchmark.reliabilityCatalog(context));
      return true;
    }

    const report = /^benchmark\/experiments\/([^/]+)$/.exec(path);
    if (report && req.method === 'GET') {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, await benchmark.report(context, identifier(report[1], 'experimentId'), reportFilter(query)));
      return true;
    }

    const artifact = /^benchmark\/(?:evaluations\/([^/]+)\/)?artifacts\/([^/]+)\/content$/.exec(path);
    if (artifact && req.method === 'GET') {
      if (harbor && !artifact[1] && query.get('view') === 'harbor-job-tasks') {
        const bundle = await harbor.downloadHarborJob(projectId, identifier(artifact[2], 'artifactId'), credential(req));
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': bundle.sizeBytes,
          'Content-Disposition': 'attachment; filename="harbor-job.zip"', 'Cache-Control': 'private, no-store' });
        await pipeline(bundle.content, res);
        return true;
      }
      const context = await authorize(req, projectId, requestId);
      sendArtifact(res, await benchmark.artifact(context, identifier(artifact[2], 'artifactId'),
        artifact[1] ? identifier(artifact[1], 'evaluationId') : undefined));
      return true;
    }

    const managed = /^experiments\/([^/]+)$/.exec(path);
    if (managed && (req.method === 'PATCH' && benchmark.rename || req.method === 'DELETE' && benchmark.remove)) {
      const id = identifier(managed[1], 'experimentId');
      if (benchmark.recognizesExperiment(id)) {
        const context = await authorize(req, projectId, requestId);
        if (req.method === 'PATCH' && benchmark.rename) {
          const body = benchmarkObject(await readBody(req, maxBodyBytes), 'experiment name');
          if (Object.keys(body).length !== 1) throw benchmarkError('BENCHMARK_INVALID_INPUT', 'invalid-input', 'Provide only the experiment name.');
          json(res, 200, await benchmark.rename(context, id, benchmarkString(body.name, 'name', 120)));
        } else if (benchmark.remove) json(res, 200, await benchmark.remove(context, id));
        return true;
      }
    }

    const removeCase = /^experiments\/([^/]+)\/cases\/([^/]+)$/.exec(path);
    if (req.method === 'DELETE' && removeCase && benchmark.removeCase &&
        benchmark.recognizesExperiment(identifier(removeCase[1], 'experimentId'))) {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, await benchmark.removeCase(context, identifier(removeCase[1], 'experimentId'), identifier(removeCase[2], 'caseId')));
      return true;
    }

    const retry = /^experiments\/([^/]+)\/(cases|results)\/([^/]+)\/retry$/.exec(path);
    if (harbor && retry && req.method === 'POST' && benchmark.recognizesExperiment(identifier(retry[1], 'experimentId'))) {
      const context = await authorize(req, projectId, requestId);
      const requestRetry = retry[2] === 'cases' ? harbor.retryHarborCase : harbor.retryHarborResult;
      json(res, 202, await requestRetry(context, identifier(retry[1], 'experimentId'), identifier(retry[3], 'retryTarget'),
        parseExperimentRetryKey(req.headers['idempotency-key'])));
      return true;
    }

    const generation = /^skills\/([^/]+)\/benchmark-generate$/.exec(path);
    if (generation && req.method === 'POST') {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, await benchmark.generateSkillSamples(context, identifier(generation[1], 'name'),
        parseSkillBenchmarkGeneration(await readBody(req, maxBodyBytes))));
      return true;
    }

    const copy = /^experiments\/([^/]+)\/copies$/.exec(path);
    if (copy && req.method === 'POST' && benchmark.recognizesExperiment(identifier(copy[1], 'experimentId'))) {
      const context = await authorize(req, projectId, requestId);
      const key = benchmarkString(req.headers['idempotency-key'], 'Idempotency-Key', 256);
      const body = req.headers['content-type'] ? benchmarkObject(await readBody(req, maxBodyBytes), 'body') : undefined;
      json(res, 202, await benchmark.copy(context, identifier(copy[1], 'experimentId'), parseBenchmarkEnvironment(body?.environment), key));
      return true;
    }

    return false;
  };
}

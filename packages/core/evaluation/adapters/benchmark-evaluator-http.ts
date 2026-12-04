import { createHash } from 'node:crypto';
import { benchmarkError } from '../validation/benchmark-input';
import type { BenchmarkEvaluationDispatch, BenchmarkScoringEnvelope } from '../interfaces/benchmark-service';

export const benchmarkResourceId = /^[A-Za-z0-9_-]{1,128}$/;
export const benchmarkServiceToken = /^[!-~]{24,512}$/;
export const benchmarkSha256 = (value: string | Uint8Array) => 'sha256:' + createHash('sha256').update(value).digest('hex');

export function benchmarkEndpoint(value: string) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Configure an HTTPS Benchmark endpoint. Loopback also supports HTTP.');
  }
  return url.href.replace(/\/$/, '');
}

export function benchmarkCallbackUrl(platform: string, projectId: string, evaluationId: string) {
  if (!benchmarkResourceId.test(projectId) || !benchmarkResourceId.test(evaluationId)) {
    throw new Error('Invalid Benchmark callback identity.');
  }
  return `${platform}/v1/projects/${projectId}/evaluation/benchmark/evaluations/${evaluationId}`;
}

export async function boundedBenchmarkBytes(response: Response, maximum: number) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return Buffer.concat(chunks, length);
      length += next.value.length;
      if (length > maximum) throw new Error('BENCHMARK_REMOTE_RESPONSE_TOO_LARGE');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function createBenchmarkEvaluatorDispatch(config: { evaluatorUrl: string; platformUrl: string; token: string }) {
  const evaluator = benchmarkEndpoint(config.evaluatorUrl) + '/api/v1/evaluations';
  const platform = benchmarkEndpoint(config.platformUrl);
  if (!benchmarkServiceToken.test(config.token)) throw new Error('Invalid Benchmark evaluator admission token.');
  return async ({ callbackToken, ...task }: BenchmarkEvaluationDispatch, signal?: AbortSignal): Promise<void> => {
    const payload: BenchmarkScoringEnvelope = {
      version: 1, ...task, callback: { url: benchmarkCallbackUrl(platform, task.projectId, task.evaluationId), token: callbackToken },
    };
    const body = JSON.stringify(payload);
    const deadline = AbortSignal.timeout(10_000);
    let response: Response;
    try {
      response = await fetch(evaluator, {
        method: 'POST', body, redirect: 'error', cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token,
          'Idempotency-Key': task.evaluationId, 'X-Agent-Insight-Request-Digest': benchmarkSha256(body) },
      });
    } catch (cause) {
      if (signal?.aborted) throw cause;
      throw benchmarkError('BENCHMARK_EVALUATOR_UNAVAILABLE', 'unavailable', 'The Benchmark evaluator could not be reached.', true);
    }
    if (response.status !== 202) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status >= 500 || [408, 425, 429].includes(response.status)) {
        throw benchmarkError('BENCHMARK_EVALUATOR_UNAVAILABLE', 'unavailable', 'The Benchmark evaluator is temporarily unavailable.', true);
      }
      throw benchmarkError('BENCHMARK_EVALUATOR_DISPATCH_REJECTED', 'unavailable', 'The Benchmark evaluator rejected this job.');
    }
    const receipt = await boundedBenchmarkBytes(response, 64 * 1024)
      .then(bytes => JSON.parse(bytes.toString('utf8')) as { evaluationId?: string; status?: string } | null)
      .catch(() => undefined);
    if (receipt?.evaluationId !== task.evaluationId || receipt.status !== 'accepted') {
      throw benchmarkError('BENCHMARK_EVALUATOR_ACK_INVALID', 'unavailable', 'The Benchmark evaluator returned an invalid receipt.', true);
    }
  };
}

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { BenchmarkEvaluatorAdmissionService } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { ErrorReporter } from '../../../../../packages/core/foundation/common/errors/app-error';
import type { ErrorCategory } from '../../../../../packages/core/foundation/common/errors/error-code';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { json, readJsonPayload } from '../../http/shared/project-request';

const digest = (value: string) => createHash('sha256').update(value).digest();
const problem = (code: string, category: ErrorCategory, safeMessage: string, cause?: unknown) =>
  new ApplicationError({ code, category, safeMessage, retryable: category === 'unavailable' }, { cause });

export function createBenchmarkEvaluatorBridge(scorer: BenchmarkEvaluatorAdmissionService,
  { token, reporter, instanceId }: { token: string; reporter: ErrorReporter; instanceId: string }) {
  if (!/^[!-~]{24,512}$/.test(token)) throw new Error('BENCHMARK_EVALUATOR_ADMISSION_TOKEN_INVALID');
  const credential = digest('Bearer ' + token);
  const server = createServer((req, res) => {
    const requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId);
    void (async () => {
      if (req.method === 'GET' && req.url === '/health') return json(res, 200, { status: 'ok' });
      if (req.method !== 'POST' || req.url !== '/api/v1/evaluations') {
        throw problem('BENCHMARK_EVALUATOR_ROUTE_NOT_FOUND', 'not-found', 'Scoring endpoint not found.');
      }
      if (!timingSafeEqual(credential, digest(req.headers.authorization ?? ''))) {
        throw problem('BENCHMARK_EVALUATOR_AUTH_REQUIRED', 'unauthenticated', 'Scoring credential is required.');
      }
      const bytes = await readJsonPayload(req, 2 * 1024 ** 2, {
        unsupportedMedia: () => problem('BENCHMARK_EVALUATOR_UNSUPPORTED_MEDIA', 'unsupported-media', 'Expected JSON.'),
        tooLarge: () => problem('BENCHMARK_EVALUATOR_JOB_TOO_LARGE', 'payload-too-large', 'Benchmark job too large.'),
      });
      const checksum = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      let job;
      try {
        job = scorer.validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
        if (req.headers['idempotency-key'] !== job.evaluationId ||
            req.headers['x-agent-insight-request-digest'] !== checksum) throw new Error('BENCHMARK_EVALUATOR_DIGEST_MISMATCH');
      } catch (error) {
        throw problem('BENCHMARK_EVALUATOR_JOB_INVALID', 'invalid-input', 'The scoring request is invalid.', error);
      }
      const accepted = await scorer.admit(job, checksum).catch(error => {
        throw problem('BENCHMARK_EVALUATOR_JOURNAL_UNAVAILABLE', 'unavailable', 'The scoring queue is temporarily unavailable.', error);
      });
      if (!accepted) throw problem('BENCHMARK_EVALUATOR_JOB_CONFLICT', 'conflict', 'The scoring request conflicts with an existing job.');
      return json(res, 202, { evaluationId: job.evaluationId, status: 'accepted' });
    })().catch(error => {
      const { category, response } = reporter.capture(error, { requestId, instanceId, module: 'benchmark-evaluator' });
      if (!res.headersSent && !res.destroyed) json(res, httpStatusForError(category), response);
      else res.destroy();
    });
  });
  server.once('close', scorer.stop);
  return server;
}

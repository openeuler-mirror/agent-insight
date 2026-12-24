import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ErrorReporter } from '../../../../../../packages/core/foundation/common/errors/app-error';
import { ApplicationError } from '../../../../../../packages/core/foundation/common/errors/runtime';
import type { ApiError } from '../../../../../../packages/core/foundation/common/errors/safe-error';
import { json } from '../../../http/shared/project-request';

import type { WorkspaceContext } from '../../../../../../packages/core/foundation/common/context/call-context';
import type { CacheStore } from '../../../../../../packages/core/foundation/storage';

type Options = {
  instanceId: string;
  reporter: ErrorReporter;
  transactional(): Promise<void>;
  analytical(): Promise<void>;
  now?: () => number;
  cache?: { store: CacheStore; context: WorkspaceContext };
};

const recheckMs = 1_000;
const reportIntervalMs = 10_000;

export function createReadinessController({ instanceId, reporter, transactional, analytical, cache,
  now = () => performance.now() }: Options) {
  type Probe = { completedAt: number; error?: ApiError };
  const cacheKey = 'readiness:' + instanceId;
  let cached: Probe | undefined;

  async function readProbe(): Promise<Probe | undefined> {
    if (!cache) return cached;
    try {
      const value = await cache.store.get(cache.context, cacheKey);
      return value && JSON.parse(new TextDecoder().decode(value)) as Probe;
    } catch { return undefined; }
  }

  async function writeProbe(probe: Probe) {
    if (cache) {
      try { await cache.store.set(cache.context, cacheKey, new TextEncoder().encode(JSON.stringify(probe)), recheckMs / 1000); }
      catch { /* Health remains driven by the stores when the cache is unavailable. */ }
    } else cached = probe;
  }
  let inProgress: Promise<ApiError | undefined> | undefined;
  let lastReport: { recordedAt: number; error: ApiError } | undefined;

  async function inspect(requestId: string) {
    const results = await Promise.allSettled([transactional(), analytical()]);
    const [transaction, analysis] = results;
    if (transaction.status === 'fulfilled' && analysis.status === 'fulfilled') {
      lastReport = undefined;
      return;
    }

    const code = transaction.status === 'fulfilled' ? 'PLATFORM_ANALYTICAL_NOT_READY' :
      analysis.status === 'fulfilled' ? 'PLATFORM_TRANSACTIONAL_NOT_READY' : 'PLATFORM_STORAGE_NOT_READY';
    const moment = now();
    if (lastReport?.error.code === code && moment - lastReport.recordedAt < reportIntervalMs) return lastReport.error;

    const failures = results.filter(result => result.status === 'rejected').map(result => result.reason as unknown);
    const error = new ApplicationError({
      code, category: 'unavailable', safeMessage: '存储依赖尚未就绪，请稍后重试。', retryable: true,
    }, { cause: failures.length === 1 ? failures[0] : new AggregateError(failures) });
    const { response } = reporter.capture(error, { requestId, module: 'readiness', instanceId });
    lastReport = { recordedAt: moment, error: response };
    return response;
  }

  async function check(requestId: string) {
    const previous = await readProbe();
    if (previous && now() - previous.completedAt < recheckMs) return previous.error;
    inProgress ??= inspect(requestId).then(async error => {
      await writeProbe({ completedAt: now(), error });
      return error;
    }).finally(() => { inProgress = undefined; });
    return inProgress;
  }

  return async (req: IncomingMessage, res: ServerResponse, path: string, requestId: string) => {
    if (req.method !== 'GET' || path !== '/ready') return false;
    const error = await check(requestId);
    if (error) {
      res.setHeader('X-Request-Id', error.request_id);
      json(res, 503, error);
    } else {
      json(res, 200, { status: 'ready', instanceId });
    }
    return true;
  };
}

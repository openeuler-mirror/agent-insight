import type { IncomingMessage, ServerResponse } from 'node:http';
import { experimentError, isOrdinaryExperimentId, parseExperimentDraft } from '../../../../../packages/core/evaluation/validation/experiment-input';
import { isBenchmarkDraft, parseBenchmarkDraft } from '../../../../../packages/core/evaluation/validation/benchmark-input';
import type { BenchmarkService } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import { ordinaryExecutionLimits, type ExperimentCatalogService, type ExperimentService } from '../../../../../packages/core/evaluation/interfaces/experiment-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';
import { experimentListQuery, experimentReportOptions } from '../../http/modules/evaluation/evaluation-query';

function operationKey(req: IncomingMessage) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[!-~]{1,256}$/.test(key)) {
    throw experimentError('EXPERIMENT_INVALID_KEY', 'invalid-input', '请提供有效的 Idempotency-Key。');
  }
  return key;
}

async function experimentBody(req: IncomingMessage) {
  const body = await readJsonPayload(req, 128 * 1024, {
    unsupportedMedia: () => experimentError('EXPERIMENT_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的 JSON 数据。'),
    tooLarge: () => experimentError('EXPERIMENT_REQUEST_TOO_LARGE', 'payload-too-large', '实验请求超过大小限制。'),
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown;
  } catch (cause) {
    throw experimentError('EXPERIMENT_INVALID_JSON', 'invalid-input', '实验请求不是有效的 JSON。', false, cause);
  }
}

export function createExperimentController(
  experiments: ExperimentService, authorize: ProjectRequest, catalog: ExperimentCatalogService, benchmark?: BenchmarkService,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(experiments|execution-targets)(?:\/([^/]+)\/(report|runs|cancellation|copies))?$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, resource, id, suffix] = match;
    const context = await authorize(req, projectId, requestId);
    if (resource === 'execution-targets' && !id && req.method === 'GET') {
      const view = url.searchParams.get('view');
      if (view !== null && view !== 'agents') {
        throw experimentError('EXPERIMENT_TARGET_VIEW_INVALID', 'invalid-input', '实验执行端查询方式无效。');
      }
      json(res, 200, view === 'agents' ? await experiments.listDeviceExecutionTargets(context) : { items: experiments.listExecutionTargets(), limits: ordinaryExecutionLimits });
      return true;
    }
    if (resource !== 'experiments') return false;
    if (!id && req.method === 'GET') {
      json(res, 200, await catalog.listExperiments(context, experimentListQuery(url.searchParams)));
      return true;
    }
    if (!id && req.method === 'POST') {
      const key = operationKey(req);
      const body = await experimentBody(req);
      const created = benchmark && isBenchmarkDraft(body)
        ? await benchmark.create(context, parseBenchmarkDraft(body), key)
        : await experiments.create(context, parseExperimentDraft(body), key);
      json(res, 201, created);
      return true;
    }
    if (id && suffix === 'report' && req.method === 'GET') {
      const options = experimentReportOptions(url.searchParams);
      if (benchmark?.recognizesExperiment(id)) {
        json(res, 200, await benchmark.overview(context, id, options));
      } else {
        const report = await experiments.report(context, id, options);
        json(res, 200, { ...report, results: report.results.map(({ teamSnapshot: _snapshot, ...row }) => row) });
      }
      return true;
    }
    if (id && suffix === 'runs' && req.method === 'POST') {
      const key = operationKey(req);
      json(res, 202, benchmark?.recognizesExperiment(id) ? await benchmark.start(context, id, key) : await experiments.start(context, id, key));
      return true;
    }
    if (id && suffix === 'copies' && req.method === 'POST' && isOrdinaryExperimentId(id)) {
      const key = operationKey(req);
      if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']) {
        throw experimentError('EXPERIMENT_COPY_BODY_UNSUPPORTED', 'invalid-input', '普通实验复测直接使用源实验配置，无需提交请求体。');
      }
      json(res, 202, await experiments.copyAndStart(context, id, key));
      return true;
    }
    if (id && suffix === 'cancellation' && req.method === 'PUT') {
      json(res, 200, benchmark?.recognizesExperiment(id) ? await benchmark.cancel(context, id) : await experiments.cancel(context, id));
      return true;
    }
    return false;
  };
}

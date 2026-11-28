import type { IncomingMessage, ServerResponse } from 'node:http';
import { experimentError, parseExperimentDraft } from '../../../../packages/core/evaluation/application/experiments';
import type { ExperimentService } from '../../../../packages/core/evaluation/experiment-service';
import { json, readJsonPayload, type ProjectRequest } from '../http/project-request';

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

export function createExperimentController(experiments: ExperimentService, authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(experiments|execution-targets)(?:\/([^/]+)\/(report|runs|cancellation))?$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, resource, id, suffix] = match;
    const context = await authorize(req, projectId, requestId);
    if (resource === 'execution-targets' && !id && req.method === 'GET') {
      json(res, 200, { items: experiments.listExecutionTargets() });
      return true;
    }
    if (resource !== 'experiments') return false;
    if (!id && req.method === 'GET') {
      json(res, 200, { items: await experiments.list(context) });
      return true;
    }
    if (!id && req.method === 'POST') {
      const key = operationKey(req);
      json(res, 201, await experiments.create(context, parseExperimentDraft(await experimentBody(req)), key));
      return true;
    }
    if (id && suffix === 'report' && req.method === 'GET') {
      json(res, 200, await experiments.report(context, id));
      return true;
    }
    if (id && suffix === 'runs' && req.method === 'POST') {
      json(res, 202, await experiments.start(context, id, operationKey(req)));
      return true;
    }
    if (id && suffix === 'cancellation' && req.method === 'PUT') {
      json(res, 200, await experiments.cancel(context, id));
      return true;
    }
    return false;
  };
}

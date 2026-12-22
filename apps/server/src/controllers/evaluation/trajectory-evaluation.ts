import { experimentCaseQuery } from './experiment-management';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ExperimentFeedbackService } from '../../../../../packages/core/evaluation/interfaces/experiment-feedback-service';
import type { DatasetVersion } from '../../../../../packages/core/evaluation/interfaces/dataset-service';
import type { CallContext } from '../../../../../packages/core/foundation/common/context/call-context';
import type { TrajectoryExperimentService } from '../../../../../packages/core/evaluation/interfaces/trajectory-experiment-service';
import { parseTrajectoryDraft, parseTrajectoryExperimentDraft, parseTrajectoryWatch } from '../../../../../packages/core/evaluation/validation/trajectory-evaluation-input';
import type { EvaluationStopCounts, OwnedEvaluationStopService, TrajectoryEvaluationService } from '../../../../../packages/core/evaluation/interfaces/trajectory-evaluation-service';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

function invalid(message: string, code = 'TRAJECTORY_INVALID_REQUEST') {
  return new ApplicationError({ code, category: 'invalid-input', safeMessage: message, retryable: false });
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const bytes = await readJsonPayload(req, maxBytes, {
    unsupportedMedia: () => new ApplicationError({
      code: 'TRAJECTORY_UNSUPPORTED_MEDIA', category: 'unsupported-media', safeMessage: '请提交未压缩的 JSON 数据。', retryable: false,
    }),
    tooLarge: () => new ApplicationError({
      code: 'TRAJECTORY_REQUEST_TOO_LARGE', category: 'payload-too-large', safeMessage: '轨迹评测请求超过大小限制。', retryable: false,
    }),
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw invalid('请求体 JSON 格式错误。', 'TRAJECTORY_INVALID_JSON');
  }
}

function textParam(query: URLSearchParams, key: string) {
  const value = query.get(key);
  if (value === null) return undefined;
  if (!value.trim()) throw invalid('查询参数 ' + key + ' 不能为空。');
  return value;
}

function integerParam(query: URLSearchParams, key: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER) {
  const value = textParam(query, key);
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw invalid('查询参数 ' + key + ' 超出有效整数范围。');
  }
  return number;
}

function booleanParam(query: URLSearchParams, key: string) {
  const value = textParam(query, key);
  if (value === undefined) return undefined;
  if (value === 'true' || value === 'false') return value === 'true';
  throw invalid('查询参数 ' + key + ' 必须是 true 或 false。');
}

function operationKey(req: IncomingMessage) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(key) || key.includes(',')) {
    throw invalid('请提供有效的 Idempotency-Key。', 'TRAJECTORY_INVALID_OPERATION_KEY');
  }
  return key;
}

export function createEvaluationStopController(services: readonly OwnedEvaluationStopService[], authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/terminate-all$/.exec(url.pathname);
    if (!match || req.method !== 'POST' || !services.length) return false;
    const context = await authorize(req, match[1], requestId);
    const counts = { cancelledEvalRows: 0, abortedEvalRuns: 0, abortedBatchRuns: 0, resetCases: 0, killedOpencode: 0 };
    const sources = await Promise.all(services.map(service => service.stopOwnedRuns(context)));
    const keys = Object.keys(counts) as (keyof EvaluationStopCounts)[];
    for (const source of sources) for (const key of keys) counts[key] += source[key] ?? 0;
    json(res, 200, { ok: true, ...counts });
    return true;
  };
}

export function createTrajectoryEvaluationController(
  service: TrajectoryEvaluationService, authorize: ProjectRequest, maxBodyBytes = 4 * 1024 ** 2,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const path = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/trajectory\/(run|runs|results)(?:\/([^/]+))?$/.exec(url.pathname);
    if (!path) return false;
    const [, projectId, resource, segment] = path;
    if (segment && (resource !== 'results' || req.method !== 'GET')) return false;
    const context = await authorize(req, projectId, requestId);
    const query = url.searchParams;
    const get = (key: string) => textParam(query, key);
    let status = 200;
    let result: unknown;
    switch (req.method + ' ' + resource) {
      case 'GET runs':
        result = await service.listRuns(context, {
          scope: get('scope'), skillName: get('skillName'), includeRunId: get('includeRunId'),
          skillVersion: integerParam(query, 'skillVersion', 0), limit: integerParam(query, 'limit', 1, 50),
          offset: integerParam(query, 'offset', 0), excludeGrayscale: booleanParam(query, 'excludeGrayscale'),
          autoWatchOnly: booleanParam(query, 'autoWatchOnly'), latestByCase: booleanParam(query, 'latestByCase'),
        });
        break;

      case 'GET results':
        if (segment) {
          let id: string;
          try {
            id = decodeURIComponent(segment);
          } catch {
            throw invalid('轨迹评测结果编号格式错误。');
          }
          result = await service.getResult(context, id);
        } else {
          result = await service.listResults(context, {
            runId: get('runId'), taskId: get('taskId'), datasetId: get('datasetId'), executionId: get('executionId'),
            limit: integerParam(query, 'limit', 1, 500), latestByCase: booleanParam(query, 'latestByCase'),
          });
        }
        break;

      case 'POST run': {
        const key = operationKey(req);
        const draft = parseTrajectoryDraft(await readJson(req, maxBodyBytes));
        result = await service.submit(context, draft, key);
        status = draft.input.mode === 'empty' ? 201 : 202;
        break;
      }

      case 'PATCH run':
        result = await service.setAutoWatch(context, parseTrajectoryWatch(await readJson(req, maxBodyBytes)));
        break;

      case 'DELETE runs': {
        const runId = get('runId');
        if (!runId) throw invalid('请提供要删除的批次编号 runId。');
        result = await service.deleteRun(context, runId);
        break;
      }

      case 'DELETE results':
        result = await service.deleteResult(context, { runId: get('runId'), resultId: get('resultId'), taskId: get('taskId') });
        break;

      default:
        return false;
    }

    json(res, status, result);
    return true;
  };
}

export function createTrajectoryExperimentController(
  service: TrajectoryExperimentService,
  authorize: ProjectRequest,
  maxBodyBytes: number,
  ownedResources: {
    matchesId(id: string): boolean;
    readDataset: (context: CallContext, id: string, revision?: string) => Promise<DatasetVersion>;
  },
  feedback?: Pick<ExperimentFeedbackService, 'withScoreAdjustments'>,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(experiments|datasets)\/([^/]+)(?:\/(report|cancellation|cases)(?:\/([^/]+)(\/retry)?)?)?$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, resource, id, subresource, caseId, retry] = match;
    const operation = req.method + ' ' + id;
    const query = url.searchParams;
    const get = (key: string) => textParam(query, key);
    if (resource === 'experiments' && !subresource) {
      if (operation === 'GET eval-runs') {
        const context = await authorize(req, projectId, requestId);
        json(res, 200, await service.listRuns(context, {
          skillName: get('skillName'), skillVersion: integerParam(query, 'skillVersion', 0),
          scope: get('scope'), includeRunId: get('includeRunId'), limit: integerParam(query, 'limit', 1, 50),
          offset: integerParam(query, 'offset', 0), excludeGrayscale: booleanParam(query, 'excludeGrayscale'),
        }));
        return true;
      }
      if (operation === 'GET eval-results') {
        const context = await authorize(req, projectId, requestId);
        json(res, 200, await service.listResults(context, {
          runId: get('runId'), taskId: get('taskId'), executionId: get('executionId'), limit: integerParam(query, 'limit', 1, 500),
        }));
        return true;
      }
      if (operation === 'POST eval-traces') {
        const context = await authorize(req, projectId, requestId);
        const key = operationKey(req);
        const draft = parseTrajectoryExperimentDraft(await readJson(req, maxBodyBytes));
        const outcome = await service.submit(context, draft, key);
        json(res, draft.input.mode === 'empty' ? 201 : 202, outcome);
        return true;
      }
    }

    if (!ownedResources.matchesId(id)) return false;
    const context = await authorize(req, projectId, requestId);
    if (resource === 'datasets') {
      if (subresource || req.method !== 'GET') return false;
      const version = await ownedResources.readDataset(context, id, get('revision'));
      res.setHeader('ETag', '"' + version.revision + '"');
      json(res, 200, version);
      return true;
    }

    if (!subresource && req.method === 'GET') {
      const management = await service.readCases(context, id, get('caseId'), experimentCaseQuery(query));
      json(res, 200, feedback ? { ...management, results: await feedback.withScoreAdjustments(context, id, management.results) } : management);
    } else if (!subresource && req.method === 'DELETE') {
      json(res, 200, await service.deleteRun(context, id));
    } else if (subresource === 'report' && !caseId && req.method === 'GET') {
      json(res, 200, await service.report(context, id));
    } else if (subresource === 'cancellation' && !caseId && req.method === 'PUT') {
      json(res, 200, await service.cancel(context, id));
    } else if (subresource === 'cases' && caseId && retry && req.method === 'POST') {
      json(res, 202, await service.retryCase(context, id, caseId, operationKey(req)));
    } else if (subresource === 'cases' && caseId && !retry && req.method === 'DELETE') {
      json(res, 200, await service.deleteCase(context, id, caseId));
    } else {
      return false;
    }
    return true;
  };
}

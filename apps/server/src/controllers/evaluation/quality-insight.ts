import type { IncomingMessage, ServerResponse } from 'node:http';
import { invalidEvaluationRequest, requestText } from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import type { QualityInsightService } from '../../../../../packages/core/evaluation/interfaces/quality-insight-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';

function dateParam(value: unknown) {
  const text = requestText(value);
  if (!Number.isFinite(Date.parse(text))) throw invalidEvaluationRequest();
  return new Date(text).toISOString();
}

function pageParam(value: string | null, fallback: number, max: number) {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) throw invalidEvaluationRequest();
  return parsed;
}

export function createQualityInsightController(app: QualityInsightService, authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/quality\/(agents|report|executions)$/.exec(url.pathname);
    if (!match || req.method !== 'GET') return false;
    const context = await authorize(req, match[1], requestId);
    if (match[2] === 'agents') {
      json(res, 200, await app.options(context));
      return true;
    }
    const query = url.searchParams;
    const agent = requestText(query.get('agent'));
    const raw = query.get('skill');
    const skill = raw === null ? undefined : requestText(raw);
    if (match[2] === 'report') {
      const window = query.get('window') ?? '1w';
      if (window !== '1d' && window !== '1w' && window !== '1m') throw invalidEvaluationRequest();
      json(res, 200, await app.report(context, { agent, skill, window }));
    } else {
      const from = dateParam(query.get('from'));
      const to = dateParam(query.get('to'));
      if (from >= to) throw invalidEvaluationRequest();
      json(res, 200, await app.executions(context, { agent, skill, from, to,
        page: pageParam(query.get('page'), 1, Number.MAX_SAFE_INTEGER), pageSize: pageParam(query.get('pageSize'), 20, 100) }));
    }
    return true;
  };
}

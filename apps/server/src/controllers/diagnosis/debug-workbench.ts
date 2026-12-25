import type { IncomingMessage, ServerResponse } from 'node:http';
import { diagnosisError } from '../../../../../packages/core/diagnosis/validation/diagnosis-input';
import type { DebugDraft, DebugHistoryDraft, DebugWorkbenchService } from '../../../../../packages/core/diagnosis/interfaces/debug-workbench-service';
import { json, readJsonBody, type ProjectRequest } from '../../http/shared/project-request';

function invalid(): never {
  throw diagnosisError('DEBUG_WORKBENCH_INVALID', 'invalid-input', 'Invalid debug workbench request.');
}

function object(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  return input as Record<string, unknown>;
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid();
  return value;
}

function optional(value: unknown, max: number) {
  return value === undefined ? undefined : text(value, max);
}

function version(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid();
  return value;
}

function executionDraft(data: Record<string, unknown>): DebugDraft {
  const { mode, query, skillName, skillVersion, tagSkill } = data;
  if (mode !== 'batch' && mode !== 'grayscale') invalid();
  return { mode, query: text(query, 16_384), skillName: optional(skillName, 200),
    skillVersion: skillVersion === undefined ? undefined : version(skillVersion), tagSkill: optional(tagSkill, 200) };
}

function historyDraft(data: Record<string, unknown>): DebugHistoryDraft {
  const { temperature } = data;
  if (temperature !== undefined && (typeof temperature !== 'number' || !Number.isFinite(temperature))) invalid();
  if (!Array.isArray(data.results) || !data.results.length || data.results.length > 2) invalid();
  const results = data.results.map(value => {
    const { jobId, side } = object(value);
    if (side !== 'a' && side !== 'b') invalid();
    return { jobId: text(jobId, 200), side } as const;
  });
  if (new Set(results.map(item => item.side)).size !== results.length) invalid();
  return { query: text(data.query, 16_384), skillName: optional(data.skillName, 200),
    versionA: data.versionA == null ? null : version(data.versionA), versionB: data.versionB == null ? null : version(data.versionB),
    temperature, results };
}

export function createDebugWorkbenchController(service: DebugWorkbenchService, authorize: ProjectRequest, maxBytes: number) {
  const base = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/diagnosis\//;
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = base.exec(url.pathname);
    if (!match) return false;
    const route = url.pathname.slice(match[0].length);
    const run = /^execute\/([A-Za-z0-9_-]+)$/.exec(route);
    const item = /^history\/([A-Za-z0-9_-]+)$/.exec(route);
    const skill = /^skill-library\/([^/]+)\/analysis-diagnosis$/.exec(route);
    const method = req.method;
    if (method === 'GET' && (run || route === 'history')) {
      const context = await authorize(req, match[1], requestId);
      json(res, 200, run ? await service.job(context, run[1]) : await service.history(context, {
        skillName: url.searchParams.get('skillName') ?? undefined, cursor: url.searchParams.get('cursor') ?? undefined,
      }));
      return true;
    }
    if (method === 'DELETE' && item) {
      await service.deleteHistory(await authorize(req, match[1], requestId), item[1]);
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      return true;
    }
    if (method !== 'POST' || (!skill && route !== 'history' && route !== 'execute')) return false;
    const context = await authorize(req, match[1], requestId);
    const key = text(req.headers['idempotency-key'], 256);
    const data = object(await readJsonBody(req, maxBytes, 'DEBUG_WORKBENCH'));
    if (skill) {
      let name: string;
      try { name = decodeURIComponent(skill[1]); } catch { return invalid(); }
      json(res, 200, await service.reviewSkill(context, name, version(data.version)));
    } else if (route === 'history') json(res, 201, await service.saveHistory(context, historyDraft(data), key));
    else json(res, 202, await service.start(context, executionDraft(data), key));
    return true;
  };
}

import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { ApiError } from '../../../../../packages/core/foundation/common/errors/safe-error';
import { filePath, invalid, skillFiles, skillName, skillWorkspaceError } from '../../../../../packages/core/optimization/validation/skill-workspace-input';
import type {
  PlanItemUpdate, SkillCatalogQuery, SkillDraft, SkillCatalogService, SkillOptimizationSessions, SkillOptimizationWorkspace, SkillReference, SkillRetestPlan,
} from '../../../../../packages/core/optimization/interfaces/skill-optimization-service';
import type { GeneratorChat, SkillGeneratorService } from '../../../../../packages/core/optimization/interfaces/skill-generator-service';
import type { WorkspaceContext } from '../../../../../packages/core/foundation/common/context/call-context';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

type ObjectBody = Record<string, unknown>;
type Reply = [status: number, body?: unknown, mediaType?: string];
interface Route {
  method: string;
  path: RegExp;
  accepts?: (query: URLSearchParams) => boolean;
  handle(context: WorkspaceContext, parts: string[], req: IncomingMessage, query: URLSearchParams): Promise<Reply>;
}

const segment = '([^/]+)';
const ids = '((?:mock-optimization-[a-z]+-[^/]+|skill-candidate-[0-9a-f]{48}))';
const sessionId = '((?:mock-optimization-session-[^/]+|skill-opt-session-[0-9a-f-]{36}))';
const planItemId = '((?:mock-optimization-item-[^/]+|skill-opt-item-[0-9a-f-]{36}-[0-9a-f-]{36}))';
const generatorIds = '((?:mock-optimization-generator|skill-generator)-[0-9a-f-]{36})';
const versionRoute = '/skills/' + segment + '/versions/([0-9]+)';
const session = '/skill-opt/sessions/' + sessionId;
const candidates = '/skill-workbench/skills/' + segment + '/optimizations';
const exact = (path: string) => new RegExp('^' + path + '$');

function decode(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    throw invalid('path');
  }
}

function text(value: unknown, field: string, length = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > length || value.includes('\0')) throw invalid(field);
  return value.trim();
}

function optionalText(value: unknown, field: string, length = 256) {
  return value === undefined || value === null || value === '' ? undefined : text(value, field, length);
}

function positive(value: unknown, field: string, limit = Number.MAX_SAFE_INTEGER, minimum = 1) {
  const parsed = typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < minimum || parsed > limit) throw invalid(field);
  return parsed;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw invalid(field);
  return value;
}

function queryFlag(value: string | null, field: string) {
  if (value !== null && value !== 'true' && value !== 'false') throw invalid(field);
  return value === 'true';
}

function choice<const T extends readonly string[]>(value: unknown, field: string, values: T): T[number] {
  if (typeof value !== 'string' || !values.includes(value)) throw invalid(field);
  return value;
}

function object(value: unknown, field = 'body'): ObjectBody {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(field);
  return value as ObjectBody;
}

function texts(value: unknown, field: string) {
  if (!Array.isArray(value) || value.length > 128) throw invalid(field);
  return value.map(item => text(item, field));
}

function filesObject(input: unknown) {
  const files = object(input, 'files');
  return skillFiles(Object.fromEntries(Object.entries(files).map(([path, value]) => {
    if (typeof value !== 'string') throw invalid('file content');
    return [filePath(path), value];
  })));
}

function readDraft(body: ObjectBody): SkillDraft {
  return {
    summary: text(body.summary, 'summary', 1024), files: filesObject(body.files),
    ...(body.resolvedIssueIds === undefined ? {} : { resolvedIssueIds: texts(body.resolvedIssueIds, 'resolvedIssueIds') }),
    ...(body.appliedPlanItemIds === undefined ? {} : { appliedPlanItemIds: texts(body.appliedPlanItemIds, 'appliedPlanItemIds') }),
  };
}

export function reference(input: unknown): SkillReference {
  const body = object(input, 'asset');
  const digest = text(body.digest, 'asset.digest');
  if (!/^sha256:[0-9a-f]{64}$/i.test(digest)) throw invalid('asset.digest');
  return { id: text(body.id, 'asset.id'), revision: text(body.revision, 'asset.revision'), digest };
}

export function findingSelection(input: unknown) {
  const body = object(input, 'selection');
  const { findings, constraints } = body;
  if (Object.keys(body).some(key => key !== 'findings' && key !== 'constraints') ||
    !Array.isArray(findings) || !findings.length || findings.length > 30 ||
    !findings.every(index => Number.isSafeInteger(index) && index >= 0) || new Set(findings).size !== findings.length) {
    throw invalid('selection.findings');
  }
  if (constraints !== undefined && (typeof constraints !== 'string' || constraints.length > 8000 || constraints.includes('\0'))) {
    throw invalid('selection.constraints');
  }
  return { findings: (findings as number[]).sort((left, right) => left - right), constraints: constraints?.trim() || undefined };
}

function retestPlan(input: unknown): SkillRetestPlan {
  const body = object(input, 'plan');
  const mode = choice(body.mode, 'plan.mode', ['score_only', 'execute_then_score']);
  if (!Array.isArray(body.evaluators) || !body.evaluators.length || body.evaluators.length > 64) throw invalid('evaluators');
  const evaluators = body.evaluators.map(input => {
    const evaluator = object(input, 'evaluator');
    return { key: text(evaluator.key, 'evaluator.key'), version: text(evaluator.version, 'evaluator.version'),
      ...(evaluator.config === undefined ? {} : { config: reference(evaluator.config) }) };
  });
  const assets = { dataset: reference(body.dataset), evaluators };
  if (mode === 'execute_then_score') return { ...assets, mode, executionTarget: text(body.executionTarget, 'executionTarget') };
  if (!Array.isArray(body.evidence) || !body.evidence.length || body.evidence.length > 512) throw invalid('evidence');
  return { ...assets, mode, evidence: body.evidence.map(input => {
    const row = object(input, 'case evidence');
    const evidence = object(row.evidence, 'evidence');
    return { caseId: text(row.caseId, 'caseId'), evidence: { artifact: reference(evidence.artifact),
      ...(evidence.traceId === undefined ? {} : { traceId: text(evidence.traceId, 'traceId') }) } };
  }) };
}

function queryCatalog(query: URLSearchParams): SkillCatalogQuery {
  const result: SkillCatalogQuery = {};
  for (const field of ['search', 'category', 'cursor'] as const) if (query.has(field)) result[field] = text(query.get(field), field);
  if (query.has('source')) result.source = choice(query.get('source'), 'source', ['all', 'uploaded', 'generated']);
  if (query.has('page')) result.page = positive(query.get('page'), 'page', 10_000);
  if (query.has('pageSize')) result.pageSize = positive(query.get('pageSize'), 'pageSize', 200);
  return result;
}

async function multipart(req: IncomingMessage, maxBodyBytes: number) {
  const contentType = req.headers['content-type'] ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType) ||
      (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
    throw skillWorkspaceError('UNSUPPORTED_MEDIA', 'unsupported-media', 'Submit a multipart Skill directory.');
  }
  const tooLarge = () => skillWorkspaceError('PAYLOAD_TOO_LARGE', 'payload-too-large', 'The Skill directory exceeds the size limit.');
  if (Number(req.headers['content-length']) > maxBodyBytes) throw tooLarge();
  let size = 0;
  const buffers: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) throw tooLarge();
    buffers.push(chunk);
  }
  try {
    return await new Response(Uint8Array.from(Buffer.concat(buffers)), { headers: { 'Content-Type': contentType } }).formData();
  } catch {
    throw invalid('multipart body');
  }
}

export async function readSkillDirectory(req: IncomingMessage, maxBodyBytes: number) {
  const form = await multipart(req, maxBodyBytes);
  const paths = form.getAll('paths').map(path => filePath(path));
  const entries = form.getAll('files');
  const folder = paths[0]?.split('/')[0];
  if (!folder || paths.length !== entries.length || paths.length > 128 || new Set(paths).size !== paths.length ||
    paths.some(path => !path.startsWith(folder + '/'))) throw invalid('directory');
  const files = await Promise.all(entries.map(async (file, index) => {
    if (typeof file === 'string' || file.size > 256 * 1024) throw invalid('file content');
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      throw invalid('file content');
    }
    return [paths[index].slice(folder.length + 1), content];
  }));
  return { name: skillName(form.get('targetSkillName') ?? folder), files: skillFiles(Object.fromEntries(files)),
    activate: queryFlag(form.get('activate') as string | null, 'activate') || !form.has('activate') };
}

function operationKey(req: IncomingMessage) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[!-~]{1,256}$/.test(key) || key.includes(',')) throw invalid('Idempotency-Key');
  return key;
}

async function streamReply(res: ServerResponse, body: { text: string; draft: SkillDraft } | GeneratorChat,
  reportError: (error: unknown) => ApiError) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  if ('completion' in body) {
    res.flushHeaders();
    const disconnect = () => { if (!res.writableEnded) body.cancel(); };
    res.once('close', disconnect);
    try {
      if (body.events) for await (const event of body.events) {
        if (res.destroyed) return;
        res.write('data: ' + JSON.stringify({ mode: event.event, payload: event.data }) + '\n\n');
      }
      const result = await body.completion;
      if (res.destroyed) return;
      if (result.text) res.write('data: ' + JSON.stringify({ mode: 'text', payload: result.text }) + '\n\n');
      res.end('data: ' + JSON.stringify({ mode: result.mode }) + '\n\n');
    } catch (error) {
      if (!res.destroyed) res.end('data: ' + JSON.stringify({ mode: 'error', payload: reportError(error) }) + '\n\n');
    } finally {
      res.off('close', disconnect);
    }
    return;
  }
  res.write('data: ' + JSON.stringify({ mode: 'text', payload: body.text }) + '\n\n');
  if ('interaction' in body && body.interaction) {
    const { event, answered } = body.interaction;
    res.once('close', () => { if (!res.writableEnded) body.cancel(); });
    res.write('data: ' + JSON.stringify({ mode: event.event, payload: event.data }) + '\n\n');
    if (await answered && !res.destroyed) {
      res.write('data: ' + JSON.stringify({ mode: event.event + '_answered', payload: { requestId: event.data.requestId } }) + '\n\n');
    }
  }
  const event = 'done' in body ? { mode: await body.done } : { mode: 'done', payload: { draft: body.draft } };
  if (!res.destroyed) res.end('data: ' + JSON.stringify(event) + '\n\n');
}

export function createSkillOptimizationController(service: SkillCatalogService | SkillOptimizationWorkspace | (SkillCatalogService & SkillOptimizationSessions),
  authorize: ProjectRequest, maxBodyBytes: number, generator?: SkillGeneratorService,
  reportError?: (error: unknown, context: WorkspaceContext) => ApiError) {
  const optimization = 'listSessions' in service ? service : undefined;
  const candidatesService = 'listCandidates' in service ? service : undefined;
  async function read(req: IncomingMessage, optional = false) {
    if (optional && req.headers['content-type'] === undefined && !req.headers['transfer-encoding'] &&
      Number(req.headers['content-length'] ?? 0) === 0) return {};
    const bytes = await readJsonPayload(req, maxBodyBytes, {
      unsupportedMedia: () => skillWorkspaceError('UNSUPPORTED_MEDIA', 'unsupported-media', 'Submit uncompressed JSON.'),
      tooLarge: () => skillWorkspaceError('PAYLOAD_TOO_LARGE', 'payload-too-large', 'The request exceeds the size limit.'),
    });
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw invalid('JSON');
    }
    return object(value);
  }

  const routes: Route[] = [
    { method: 'GET', path: exact('/skills/sync-enterprise'), async handle(context) {
      return [200, await service.getEnterpriseSync(context)];
    } },
    { method: 'POST', path: exact('/skills/sync-enterprise'), async handle(context, _, req) {
      if (Object.keys(await read(req, true)).length) throw invalid('body');
      return [200, await service.syncEnterprise(context)];
    } },
    { method: 'GET', path: exact('/skills'), async handle(context, _, _req, query) {
      return [200, await service.listSkills(context, queryCatalog(query))];
    } },
    { method: 'DELETE', path: exact('/skills'), async handle(context, _, _req, query) {
      await service.deleteSkill(context, skillName(query.get('name')));
      return [204];
    } },
    { method: 'GET', path: exact('/skills/by-name'), async handle(context, _, _req, query) {
      if (query.get('sourceOwner')) throw invalid('sourceOwner');
      return [200, await service.getSkill(context, skillName(query.get('name')),
        query.has('previewVersion') ? positive(query.get('previewVersion'), 'previewVersion', Number.MAX_SAFE_INTEGER, 0) : undefined)];
    } },
    { method: 'GET', path: exact('/skills/logs'), async handle(context, _, _req, query) {
      return [200, await service.listLogs(context, skillName(query.get('skill')),
        query.has('version') ? positive(query.get('version'), 'version') : undefined, {
          cursor: optionalText(query.get('cursor'), 'cursor', 512),
          limit: query.has('limit') ? positive(query.get('limit'), 'limit', 200) : 50,
        })];
    } },
    { method: 'POST', path: exact('/skills/upload'), async handle(context, _, req) {
      const archive = await readSkillDirectory(req, maxBodyBytes);
      return [201, await service.storeSkill(context, archive.name, archive.files, archive.activate, 'uploaded',
        req.headers['idempotency-key'] === undefined ? undefined : operationKey(req))];
    } },
    { method: 'GET', path: exact('/skills/' + segment + '/versions'), async handle(context, [name]) {
      return [200, await service.versionStatistics(context, skillName(name))];
    } },
    { method: 'POST', path: exact('/skills/' + segment + '/versions'), async handle(context, [name], req) {
      const body = await read(req);
      return [201, await service.createVersion(context, skillName(name), text(body.content, 'content', 256 * 1024),
        optionalText(body.changeLog, 'changeLog', 1024),
        req.headers['idempotency-key'] === undefined ? undefined : operationKey(req))];
    } },
    { method: 'POST', path: exact('/skills/' + segment + '/activate'), async handle(context, [name], req) {
      const body = await read(req);
      if (body.sync === true) throw skillWorkspaceError('UNSUPPORTED_SYNC', 'unsupported-operation', 'External Skill sync is unavailable in the mock workspace.');
      return [200, await service.activateVersion(context, skillName(name), positive(body.version, 'version'))];
    } },
    { method: 'POST', path: exact('/skills/' + segment + '/toggle'), async handle(context, [name], req) {
      const body = await read(req);
      await service.toggleSkill(context, skillName(name), bool(body.isUploaded, 'isUploaded'));
      return [204];
    } },
    { method: 'GET', path: exact(versionRoute), async handle(context, [name, version], _req, query) {
      return [200, await service.getVersion(context, skillName(name), positive(version, 'version', Number.MAX_SAFE_INTEGER, 0), queryFlag(query.get('includeFiles'), 'includeFiles'))];
    } },
    { method: 'DELETE', path: exact(versionRoute), async handle(context, [name, version]) {
      await service.deleteVersion(context, skillName(name), positive(version, 'version'));
      return [204];
    } },
    { method: 'GET', path: exact(versionRoute + '/files/' + segment), async handle(context, [name, version, path], _req, query) {
      if (query.get('sourceOwner')) throw invalid('sourceOwner');
      return [200, await service.getFile(context, skillName(name), positive(version, 'version', Number.MAX_SAFE_INTEGER, 0), filePath(path))];
    } },
    { method: 'GET', path: exact(versionRoute + '/download'), async handle(context, [name, version]) {
      return [200, await service.downloadVersion(context, skillName(name), positive(version, 'version')), 'application/zip'];
    } },
    { method: 'POST', path: exact(versionRoute + '/verification'), async handle(context, [name, version], req) {
      const body = await read(req);
      const result = choice(body.result, 'result', ['passed', 'failed']);
      if (Object.keys(body).some(key => key !== 'result' && key !== 'note')) throw invalid('body');
      if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000 || body.note.includes('\0'))) {
        throw invalid('note');
      }
      return [200, await service.recordExternalVerification(context, skillName(name), positive(version, 'version'), result, body.note)];
    } },
    { method: 'GET', path: exact(versionRoute + '/parse-flow'), async handle(context, [name, version]) {
      return [200, await service.getFlow(context, skillName(name), positive(version, 'version'))];
    } },
    { method: 'POST', path: exact(versionRoute + '/parse-flow'), async handle(context, [name, version], req) {
      if (Object.keys(await read(req, true)).length) throw invalid('body');
      return [200, await service.parseFlow(context, skillName(name), positive(version, 'version'))];
    } },
  ];

  if (candidatesService) {
    routes.push(
      { method: 'POST', path: exact('/candidates'), async handle(context, _, req) {
        const body = await read(req);
        const selection = body.selection === undefined ? undefined : findingSelection(body.selection);
        return [201, await candidatesService.proposeFromDiagnosis(context, text(body.diagnosisId, 'diagnosisId'),
          reference(body.skill), operationKey(req), selection)];
      } },
      { method: 'POST', path: exact('/candidates/' + ids + '/retests'), async handle(context, [id], req) {
        const body = await read(req);
        return [202, await candidatesService.retestWithPlan(context, id, retestPlan(body.plan), operationKey(req))];
      } },
    );
  }
  if (optimization) {
    routes.push(
      { method: 'GET', path: exact('/skill-sessions'), accepts: query => query.get('kind') === 'opt', async handle(context, _, _req, query) {
        return [200, { kind: 'opt', sessions: await optimization.listSessions(context, skillName(query.get('skillName')), positive(query.get('baseVersion'), 'baseVersion')) }];
      } },
      { method: 'GET', path: exact(session), async handle(context, [id]) {
        return [200, { session: await optimization.getSession(context, id) }];
      } },
      { method: 'POST', path: exact('/skill-opt/sessions'), async handle(context, _, req) {
        const body = await read(req);
        return [201, { session: await optimization.openSession(context, skillName(body.skillName), positive(body.baseVersion, 'baseVersion'), req.headers['idempotency-key'] === undefined ? undefined : operationKey(req)) }];
      } },
      { method: 'PATCH', path: exact(session), async handle(context, [id], req) {
        return [200, { session: await optimization.renameSession(context, id, text((await read(req)).title, 'title', 120)) }];
      } },
      { method: 'DELETE', path: exact(session), async handle(context, [id]) {
        await optimization.closeSession(context, id);
        return [204];
      } },
      { method: 'GET', path: exact('/skill-opt/plan'), accepts: query => exact(sessionId).test(query.get('sessionId') ?? ''), async handle(context, _, _req, query) {
        return [200, { plan: await optimization.getPlan(context, text(query.get('sessionId'), 'sessionId')) }];
      } },
      { method: 'POST', path: exact('/skill-opt/plan'), async handle(context, _, req) {
        const body = await read(req);
        return [200, { plan: await optimization.createPlan(context, text(body.sessionId, 'sessionId'), skillName(body.skillName), positive(body.baseVersion, 'baseVersion')) }];
      } },
      { method: 'PATCH', path: exact('/skill-opt/plan/items/' + planItemId), async handle(context, [id], req) {
        const body = await read(req);
        const change: PlanItemUpdate = {};
        if (body.route !== undefined) change.route = choice(body.route, 'route', ['core', 'reference', 'backlog']);
        if (body.status !== undefined) change.status = choice(body.status, 'status', ['pending', 'dismissed', 'deferred']);
        if (body.conflictResolution !== undefined) change.conflictResolution = text(body.conflictResolution, 'conflictResolution');
        if (!Object.keys(change).length) throw invalid('plan item');
        return [200, { item: await optimization.editPlanItem(context, id, change) }];
      } },
      { method: 'POST', path: exact('/skill-opt/chat'), async handle(context, _, req) {
        const body = await read(req);
        const planId = optionalText(body.planId, 'planId');
        const userFeedback = planId && body.userFeedback === '' ? '' : text(body.userFeedback, 'userFeedback', 8192);
        return [200, await optimization.chat(context, { threadId: text(body.threadId, 'threadId'), skillName: skillName(body.skillName),
          baseVersion: positive(body.baseVersion, 'baseVersion'), userFeedback, planId }), 'text/event-stream'];
      } },
      { method: 'POST', path: exact(session + '/iterations'), async handle(context, [id], req) {
        return [201, { iteration: await optimization.saveIteration(context, id, readDraft(await read(req))) }];
      } },
      { method: 'POST', path: exact(session + '/iterations/([0-9]+)/apply'), async handle(context, [id, draft], req) {
        if (Object.keys(await read(req, true)).length) throw invalid('body');
        return [200, await optimization.applyIteration(context, id, positive(draft, 'draftNumber'))];
      } },
      { method: 'GET', path: exact('/skill-library/' + segment + '/optimization-points'), async handle(context, [name], _req, query) {
        return [200, { issues: await optimization.listPoints(context, skillName(name), positive(query.get('version'), 'version'),
          queryFlag(query.get('includeResolved'), 'includeResolved')) }];
      } },
      { method: 'PATCH', path: exact('/skill-library/' + segment + '/optimization-points/resolve'), async handle(context, [name], req) {
        const body = await read(req);
        return [200, { resolvedCount: await optimization.resolvePoints(context, skillName(name), text(body.threadId, 'threadId'), texts(body.ids, 'ids')) }];
      } },
    );
  }
  if (candidatesService) {
    routes.push(
      { method: 'GET', path: exact(candidates), async handle(context, [name], _req, query) {
        if (query.has('downloadDraft')) {
          if (query.getAll('downloadDraft').length !== 1 || query.getAll('sessionId').length !== 1 ||
              query.has('downloadCandidate') || query.has('diagnosisId')) throw invalid('downloadDraft');
          return [200, await candidatesService.downloadDraft(context, skillName(name), positive(query.get('version'), 'version'),
            text(query.get('sessionId'), 'sessionId'), positive(query.get('downloadDraft'), 'downloadDraft')), 'application/zip'];
        }
        if (query.has('downloadCandidate')) {
          const id = text(query.get('downloadCandidate'), 'downloadCandidate');
          if (!exact(ids).test(id) || query.getAll('downloadCandidate').length !== 1 || query.has('sessionId') || query.has('diagnosisId')) {
            throw invalid('downloadCandidate');
          }
          return [200, await candidatesService.downloadCandidate(context, skillName(name), positive(query.get('version'), 'version'), id), 'application/zip'];
        }
        const diagnosisId = query.has('diagnosisId') ? text(query.get('diagnosisId'), 'diagnosisId') : undefined;
        return [200, { records: await candidatesService.listCandidates(context, skillName(name), positive(query.get('version'), 'version'),
          optionalText(query.get('sessionId'), 'sessionId'), diagnosisId) }];
      } },
      { method: 'POST', path: exact(candidates), async handle(context, [name], req) {
        const body = await read(req);
        return [201, { record: await candidatesService.createCandidate(context, skillName(name), { sessionId: text(body.sessionId, 'sessionId'),
          summary: text(body.summary, 'summary', 1024), baseVersion: positive(body.baseVersion, 'baseVersion'), candidateFiles: filesObject(body.candidateFiles),
          sourceKind: choice(body.sourceKind, 'sourceKind', ['evaluation', 'experiment', 'user']),
          sourceExperimentId: optionalText(body.sourceExperimentId, 'sourceExperimentId'), staticEvaluationId: optionalText(body.staticEvaluationId, 'staticEvaluationId') }) }];
      } },
      { method: 'POST', path: exact(candidates + '/' + ids + '/retest'), async handle(context, [name, id], req) {
        if (Object.keys(await read(req, true)).length) throw invalid('body');
        return [200, await candidatesService.retestCandidate(context, skillName(name), id)];
      } },
      { method: 'POST', path: exact(candidates + '/' + ids + '/publish'), async handle(context, [name, id], req) {
        const body = await read(req);
        if (body.confirmed !== true || body.verificationMode !== 'external' || body.activate !== false) throw invalid('confirmation');
        const { version } = await candidatesService.publishCandidate(context, skillName(name), id);
        return [200, { version }];
      } },
      { method: 'POST', path: exact(candidates + '/' + ids + '/abandon'), async handle(context, [name, id], req) {
        if (Object.keys(await read(req, true)).length) throw invalid('body');
        return [200, { record: await candidatesService.abandonCandidate(context, skillName(name), id) }];
      } },
    );
  }

  if (generator) {
    const base = '/skill-generator';
    const generatorSession = base + '/sessions/' + generatorIds;
    const thread = (query: URLSearchParams) => text(query.get('threadId'), 'threadId');
    const workspacePath = (query: URLSearchParams) => text(query.get('path'), 'path', 544);
    routes.push(
      { method: 'GET', path: exact('/skill-sessions'), accepts: query => query.get('kind') === 'generator', async handle(context) {
        return [200, { kind: 'generator', sessions: await generator.list(context) }];
      } },
      { method: 'POST', path: exact(base + '/sessions'), async handle(context, _, req) {
        const title = text((await read(req)).title, 'title', 120);
        return [201, { session: await generator.open(context, title, operationKey(req)) }];
      } },
      { method: 'GET', path: exact(generatorSession), async handle(context, [id]) {
        return [200, { session: await generator.read(context, id) }];
      } },
      { method: 'PATCH', path: exact(generatorSession), async handle(context, [id], req) {
        return [200, { session: await generator.rename(context, id, text((await read(req)).title, 'title', 120)) }];
      } },
      { method: 'DELETE', path: exact(generatorSession), async handle(context, [id]) {
        await generator.remove(context, id);
        return [204];
      } },
      { method: 'POST', path: exact(base + '/chat'), async handle(context, _, req) {
        const body = await read(req);
        const settings = {
          modelConfigId: body.modelConfigId === undefined || body.modelConfigId === null ? null : text(body.modelConfigId, 'modelConfigId'),
          scenario: choice(body.scenario === undefined ? 'general' : body.scenario, 'scenario', ['general', 'ops']),
          webSearchEnabled: body.webSearchEnabled === undefined ? false : bool(body.webSearchEnabled, 'webSearchEnabled'),
        };
        return [200, await generator.start(context, text(body.threadId, 'threadId'), text(body.message, 'message', 32768), operationKey(req), settings),
          'text/event-stream'];
      } },
      { method: 'POST', path: exact(base + '/chat/stop'), async handle(context, _, req) {
        return [200, await generator.stop(context, text((await read(req)).threadId, 'threadId'))];
      } },
      { method: 'GET', path: exact(base + '/attachments'), async handle(context, _, _req, query) {
        return [200, { items: await generator.listAttachments(context, thread(query)) }];
      } },
      { method: 'POST', path: exact(base + '/attachments'), async handle(context, _, req) {
        const form = await multipart(req, maxBodyBytes);
        const id = text(form.get('threadId'), 'threadId');
        const files = form.getAll('files');
        if (!files.length || files.length > 32) throw invalid('attachments');
        const accepted = await generator.uploadAttachments(context, id, await Promise.all(files.map(async file => {
          if (typeof file === 'string' || file.size > 256 * 1024) throw invalid('attachment');
          return { name: filePath(file.name), mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
        })));
        return [200, { items: await generator.listAttachments(context, id),
          accepted: accepted.map(item => ({ name: item.name, bytes: item.size, textName: null })), errors: [] }];
      } },
      { method: 'DELETE', path: exact(base + '/attachments'), async handle(context, _, _req, query) {
        return [200, { ok: true, items: await generator.removeAttachment(context, thread(query), filePath(query.get('name'))) }];
      } },
      { method: 'GET', path: exact(base + '/download/' + generatorIds), async handle(context, [id]) {
        return [200, await generator.downloadSession(context, id), 'application/zip'];
      } },
      { method: 'GET', path: exact(base + '/files/list'), async handle(context, _, _req, query) {
        const path = workspacePath(query);
        return [200, { path, items: await generator.listFiles(context, thread(query), path) }];
      } },
      { method: 'GET', path: exact(base + '/files/info'), async handle(context, _, _req, query) {
        return [200, await generator.fileInfo(context, thread(query), workspacePath(query))];
      } },
      { method: 'GET', path: exact(base + '/files/content'), async handle(context, _, _req, query) {
        return [200, await generator.readFile(context, thread(query), workspacePath(query))];
      } },
      { method: 'PUT', path: exact(base + '/files/content'), async handle(context, _, req) {
        const body = await read(req);
        if (typeof body.content !== 'string') throw invalid('content');
        return [200, await generator.saveFile(context, text(body.threadId, 'threadId'), text(body.path, 'path', 544),
          body.content, text(body.previousModifiedAt, 'previousModifiedAt'))];
      } },
      { method: 'GET', path: exact(base + '/files/download'), async handle(context, _, _req, query) {
        return [200, await generator.downloadFile(context, thread(query), workspacePath(query)), 'application/octet-stream'];
      } },
      { method: 'POST', path: exact('/skills/publish'), async handle(context, _, req) {
        return [200, await generator.publish(context, text((await read(req)).sessionId, 'sessionId'))];
      } },
    );
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/optimization(\/.*)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, path] = match;
    for (const route of routes) {
      if (route.method !== req.method || route.accepts && !route.accepts(url.searchParams)) continue;
      const parts = route.path.exec(path);
      if (!parts) continue;
      const caller = await authorize(req, projectId, requestId);
      const cancellation = path === '/skill-opt/chat' ? new AbortController() : undefined;
      if (cancellation && res.destroyed) return true;
      const onClose = () => { if (!res.writableEnded) cancellation?.abort(); };
      if (cancellation) res.once('close', onClose);
      const context = cancellation ? { ...caller, signal: caller.signal
        ? AbortSignal.any([caller.signal, cancellation.signal]) : cancellation.signal } : caller;
      try {
        const [status, body, mediaType] = await route.handle(context, parts.slice(1).map(decode), req, url.searchParams);
        if (cancellation?.signal.aborted) return true;
        if (status === 204) {
          res.writeHead(status, { 'Cache-Control': 'no-store' }).end();
        } else if (mediaType === 'text/event-stream') {
          await streamReply(res, body as { text: string; draft: SkillDraft } | GeneratorChat, error =>
            reportError?.(error, context) ?? { code: 'OPTIMIZATION_GENERATION_FAILED', error_id: randomUUID(),
              request_id: context.requestId, message: 'The Skill generation request did not complete.', retryable: false });
        } else if (mediaType) {
          res.writeHead(status, { 'Content-Type': mediaType, 'Content-Disposition': mediaType === 'application/zip' ? 'attachment; filename="skill.zip"' : 'attachment', 'Cache-Control': 'no-store' });
          res.end(body as Uint8Array);
        } else {
          json(res, status, body);
        }
      } catch (error) {
        if (!cancellation?.signal.aborted) throw error;
      } finally {
        if (cancellation) res.off('close', onClose);
      }
      return true;
    }
    return false;
  };
}

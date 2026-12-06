import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  FaultInjectionService, FaultProgress, FaultRasReportEvent, FaultStatus, FaultTaskDraft, WorkerContext, WorkerPlatform,
} from '../../../../packages/core/foundation/fault-injection/fault-injection-service';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { json, readJsonPayload, type ProjectRequest } from '../http/project-request';

type JsonObject = Record<string, unknown>;
const prefix = '/v1/platform/fault-injection';
const statuses: FaultStatus[] = ['queued', 'collecting', 'running', 'completed', 'failed', 'stopped'];
const digest = (value: string) => createHash('sha256').update(value).digest();

function routeError(code: string, category: 'invalid-input' | 'unauthenticated' | 'forbidden' | 'unsupported-media' | 'payload-too-large', message: string) {
  return new ApplicationError({ code: 'FAULT_' + code, category, safeMessage: message, retryable: false });
}
const invalid = (field: string) => routeError('INVALID_REQUEST', 'invalid-input', 'Invalid reliability request field: ' + field);
function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('body');
  return value as JsonObject;
}
function text(value: unknown, field: string, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw invalid(field);
  return value.trim();
}
function optionalText(value: unknown, field: string, max?: number) {
  return value === undefined || value === null ? undefined : text(value, field, max);
}
function optionalBoolean(value: unknown, field: string) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalid(field);
  return value;
}
function optionalInteger(value: unknown, field: string, max: number) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) throw invalid(field);
  return value;
}
function parseRasEvents(input: unknown): readonly FaultRasReportEvent[] | undefined {
  if (input === undefined) return;
  if (!Array.isArray(input) || !input.length || input.length > 16) throw invalid('rasEvents');
  const events = input.map<FaultRasReportEvent>(value => {
    const row = object(value);
    const { type } = row;
    if (type !== 'anomaly' && type !== 'action_result') throw invalid('rasEvents.type');
    const ts = typeof row.ts === 'number' && Number.isSafeInteger(row.ts) && row.ts >= 0
      ? new Date(row.ts) : new Date(text(row.ts, 'rasEvents.ts', 64));
    if (!Number.isFinite(+ts)) throw invalid('rasEvents.ts');
    return { type, ts: ts.toISOString(), deliveryId: text(row.deliveryId, 'rasEvents.deliveryId', 512),
      anomalyKind: optionalText(row.anomalyKind, 'rasEvents.anomalyKind', 128), severity: optionalText(row.severity, 'rasEvents.severity', 32),
      summary: optionalText(row.summary, 'rasEvents.summary', 4096), actionTypes: optionalText(row.actionTypes, 'rasEvents.actionTypes', 512),
      payload: row.payload === undefined ? undefined : object(row.payload) };
  });
  if (new Set(events.map(row => row.deliveryId)).size !== events.length) throw invalid('rasEvents.deliveryId');
  return events;
}
function decode(value: string) {
  try {
    return text(decodeURIComponent(value), 'path');
  } catch {
    throw invalid('path');
  }
}
function taskIdList(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 128) throw invalid('taskIds');
  return [...new Set(value.map(id => text(id, 'taskId')))];
}
function parseDraft(body: JsonObject, managed: boolean): FaultTaskDraft {
  const workspace = body.workspace === '' ? undefined : optionalText(body.workspace, 'workspace', 64);
  if (workspace && (managed ? !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(workspace) : workspace !== 'fixture-only')) {
    throw invalid('workspace');
  }
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 20) throw invalid('items');
  return {
    name: optionalText(body.name, 'name'), platform: text(body.platform, 'platform'), agent: text(body.agent, 'agent'),
    model: optionalText(body.model, 'model') ?? null, prompt: optionalText(body.prompt, 'prompt', 4096),
    timeoutSeconds: optionalInteger(body.timeout_seconds, 'timeout_seconds', 300), workspace,
    items: body.items.map(item => {
      const row = object(item);
      const submode = optionalText(row.submode, 'submode', 64) ?? null;
      if (!managed && submode !== null) throw invalid('submode');
      return { fault: text(row.fault, 'fault'), submode };
    }),
  };
}

export function parseFaultInventory(value: unknown): Record<string, WorkerPlatform> | undefined {
  if (value === undefined) return;
  const platforms = Object.entries(object(object(value).platforms));
  if (platforms.length > 32) throw invalid('platforms');
  const options = (items: unknown, field: string) => {
    if (items === undefined) return [];
    if (!Array.isArray(items) || items.length > 128) throw invalid(field);
    const rows = items.map(item => {
      const row = object(item);
      const id = text(row.id, field, 128);
      return { id, label: optionalText(row.label, field, 128) ?? id };
    });
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw invalid(field);
    return rows;
  };
  return Object.fromEntries(platforms.map(([id, item]) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw invalid('platform');
    const incoming = object(item);
    return [id, { ready: optionalBoolean(incoming.ready, 'ready') ?? false,
      agents: options(incoming.agents, 'agents'), models: options(incoming.models, 'models') }];
  }));
}

function parseProgress(body: JsonObject, managed: boolean): FaultProgress {
  for (const field of ['interactions', 'markers']) if (body[field] !== undefined &&
      (!Array.isArray(body[field]) || body[field].length > 128)) throw invalid(field);
  const judge = body.judge === undefined ? undefined : object(body.judge);
  return {
    taskId: managed ? undefined : optionalText(body.taskId, 'taskId'), fault: optionalText(body.fault, 'fault'),
    framework: optionalText(body.framework, 'framework'), allowPartial: optionalBoolean(body.allowPartial, 'allowPartial'),
    stopped: optionalBoolean(body.stopped, 'stopped'), failed: optionalText(body.error, 'error', 8192) !== undefined,
    ...(managed && {
      leaseToken: optionalText(body.leaseToken, 'leaseToken', 64),
      sessionId: optionalText(body.sessionTaskId ?? body.taskId, 'sessionTaskId'),
      sessionAligned: optionalBoolean(body.sessionAligned, 'sessionAligned'),
      faultActivated: optionalBoolean(body.faultActivated, 'faultActivated'),
      interactions: (body.interactions as unknown[] | undefined)?.map(input => {
        const row = object(input);
        return { role: text(row.role, 'role', 64), content: text(row.content, 'content', 16_384) };
      }),
      markers: (body.markers as unknown[] | undefined)?.map(object),
      rasEvents: parseRasEvents(body.rasEvents),
      judge: judge ? { outcome: text(judge.outcome, 'outcome'), faultContainmentStatus: text(judge.faultContainmentStatus, 'faultContainmentStatus'),
        reason: text(judge.reason, 'reason', 4096) } : undefined,
    }),
  };
}

export function parseFaultDeviceResult(raw: unknown): FaultProgress {
  return parseProgress(object(raw), true);
}

export function createFaultInjectionController(service: FaultInjectionService, authorize: ProjectRequest, maxBodyBytes: number,
  config: { projectId: string; worker?: { id: string; token: string }; managed?: boolean },
) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(config.projectId) || config.worker &&
    (!/^[a-zA-Z0-9_-]{1,128}$/.test(config.worker.id) || !/^[!-~]{24,512}$/.test(config.worker.token))) {
    throw new Error('Invalid reliability worker configuration');
  }
  const workerKey = config.worker ? digest(config.worker.token) : undefined;
  function authenticateWorker(req: IncomingMessage, requestId: string): WorkerContext {
    const credential = /^Bearer ([!-~]{24,512})$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!config.worker || !workerKey || !credential || !timingSafeEqual(digest(credential), workerKey)) {
      throw routeError('WORKER_UNAUTHORIZED', 'unauthenticated', 'A dedicated reliability worker credential is required.');
    }
    return { projectId: config.projectId, workerId: config.worker.id, requestId };
  }
  function verifyWorker(context: WorkerContext, value: unknown) {
    if (value !== null && value !== undefined && value !== context.workerId) {
      throw routeError('WORKER_FORBIDDEN', 'forbidden', 'The worker identity does not match the credential.');
    }
  }
  async function read(req: IncomingMessage, optional = false) {
    if (optional && !req.headers['content-type'] && !req.headers['transfer-encoding'] &&
        Number(req.headers['content-length'] ?? 0) === 0) return {};
    const bytes = await readJsonPayload(req, Math.min(maxBodyBytes, 128 * 1024), {
      unsupportedMedia: () => routeError('UNSUPPORTED_MEDIA', 'unsupported-media', 'Submit uncompressed JSON.'),
      tooLarge: () => routeError('PAYLOAD_TOO_LARGE', 'payload-too-large', 'The reliability request exceeds the size limit.'),
    });
    try {
      return object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    } catch {
      throw invalid('JSON');
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    if (!url.pathname.startsWith(prefix + '/')) return false;
    const path = url.pathname.slice(prefix.length);
    const { method } = req;
    const collect = /^\/runs\/([^/]+)\/collect-result$/.exec(path);
    if ((method === 'POST' && (path === '/worker/claim' || path === '/worker/heartbeat' || collect)) ||
        (method === 'GET' && path === '/worker/commands')) {
      const context = authenticateWorker(req, requestId);
      if (path === '/worker/commands') {
        verifyWorker(context, url.searchParams.get('workerId'));
        json(res, 200, { commands: await service.commands(context) });
      } else {
        const body = await read(req, true);
        verifyWorker(context, body.workerId);
        if (path === '/worker/claim') {
          json(res, 200, await service.claim(context, optionalInteger(body.limit, 'limit', 16) ?? 1));
        } else if (path === '/worker/heartbeat') {
          if (body.active !== undefined && (!Array.isArray(body.active) || body.active.length > 16)) throw invalid('active');
          const active = (body.active as unknown[] | undefined)?.map(ref => {
            const item = object(ref);
            return { runId: text(item.runId, 'runId', 64), leaseToken: text(item.leaseToken, 'leaseToken', 64) };
          });
          json(res, 200, await service.heartbeat(context, {
            hostname: optionalText(body.hostname, 'hostname'), version: optionalText(body.version, 'version'),
            ...(config.managed && { active, inventory: parseFaultInventory(body.inventory) }),
          }));
        } else if (collect) {
          json(res, 200, await service.collect(context, decode(collect[1]), parseProgress(body, config.managed === true)));
        }
      }
      return true;
    }
    const skill = /^\/faults\/([^/]+)\/skill$/.exec(path);
    const inventory = /^\/platforms\/([^/]+)\/(agents|models)$/.exec(path);
    const task = /^\/task\/([^/]+)$/.exec(path);
    const rerun = /^\/task\/([^/]+)\/rerun$/.exec(path);
    const trace = /^\/runs\/([^/]+)\/trace$/.exec(path);
    if (method === 'GET' && (path === '/faults' || path === '/health' || path === '/setup' || path === '/tasks' || skill || inventory || task || trace)) {
      const context = await authorize(req, config.projectId, requestId);
      if (path === '/faults') {
        json(res, 200, { faults: await service.catalog(context, optionalText(url.searchParams.get('platform'), 'platform')) });
      } else if (path === '/setup') {
        const content = await service.setupInstructions(context);
        res.writeHead(200, { 'Content-Type': 'text/x-shellscript; charset=utf-8',
          'Content-Disposition': `attachment; filename="${config.managed ? 'reliability-worker' : 'reliability-fixture'}.sh"`, 'Cache-Control': 'no-store' });
        res.end(content);
      } else if (path === '/health') {
        json(res, 200, await service.health(context));
      } else if (path === '/tasks') {
        const raw = url.searchParams.get('status');
        const status = statuses.find(item => item === raw);
        if (raw !== null && !status) throw invalid('status');
        json(res, 200, { tasks: await service.listTasks(context, status) });
      } else if (skill) {
        json(res, 200, await service.readSkill(context, decode(skill[1])));
      } else if (inventory) {
        const { agents, models, ...view } = await service.inventory(context, decode(inventory[1]));
        const key = inventory[2];
        const values = key === 'agents' ? agents : models;
        json(res, 200, { ...view, [key]: values, default: values[0]?.id ?? null });
      } else if (task) {
        json(res, 200, { task: await service.getTask(context, decode(task[1])) });
      } else if (trace) {
        json(res, 200, await service.trace(context, decode(trace[1])));
      }
      return true;
    }

    if (method === 'POST' && (path === '/tasks' || path === '/tasks/delete' || path === '/tasks/stop' || rerun)) {
      const context = await authorize(req, config.projectId, requestId);
      const body = await read(req, Boolean(rerun));
      if (path === '/tasks') {
        json(res, 200, await service.createTask(context, parseDraft(body, config.managed === true)));
      } else if (path === '/tasks/delete') {
        json(res, 200, { ok: true, deleted: await service.deleteTasks(context, taskIdList(body.taskIds)) });
      } else if (path === '/tasks/stop') {
        json(res, 200, { ok: true, count: await service.stopTasks(context, taskIdList(body.taskIds)) });
      } else if (rerun) {
        json(res, 200, await service.rerunTask(context, decode(rerun[1]), optionalInteger(body.timeout_seconds, 'timeout_seconds', 300)));
      }
      return true;
    }
    return false;
  };
}

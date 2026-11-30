import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AgentConsoleInput, AgentRuntimeConsoleService, ConsoleEvent, ConsoleReplyScope, InteractionReply,
} from '../../../../packages/core/foundation/agent-runtime/console-service';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { json, readJsonPayload, type ProjectRequest } from '../http/project-request';

function requestError(code: string, category: 'invalid-input' | 'unsupported-media' | 'payload-too-large' | 'unsupported-operation', message: string) {
  return new ApplicationError({ code, category, safeMessage: message, retryable: false });
}
const invalid = (field: string) => requestError('RUNTIME_INVALID_INPUT', 'invalid-input', 'Invalid runtime field: ' + field);
const settingsPath = /^\/v1\/projects\/([a-zA-Z0-9_-]{1,128})\/platform\/agent-runtimes$/;
const agentPath = /^\/v1\/platform\/agent\/(run|stream|respond)$/;

function object(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('body');
  return input as Record<string, unknown>;
}

function text(input: unknown, field: string, limit = 256): string {
  if (typeof input !== 'string' || !input.trim() || input.length > limit || input.includes('\0')) throw invalid(field);
  return input.trim();
}

function optionalText(input: unknown, field: string, limit?: number) {
  return input === undefined || input === null ? undefined : text(input, field, limit);
}

function integer(value: unknown, field: string, bounds: { min?: number; max?: number } = {}) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (bounds.min ?? 0) || value > (bounds.max ?? Number.MAX_SAFE_INTEGER)) {
    throw invalid(field);
  }
  return value;
}

function project(value: unknown) {
  const parsed = text(value, 'projectId', 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(parsed)) throw invalid('projectId');
  return parsed;
}

function keyOf(req: IncomingMessage) {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !/^[!-~]{1,256}$/.test(value) || value.includes(',')) throw invalid('Idempotency-Key');
  return value;
}

function draft(body: Record<string, unknown>): AgentConsoleInput {
  if (body.model !== undefined || body.modelOptions !== undefined) {
    throw requestError('RUNTIME_EXTERNAL_MODEL_UNAVAILABLE', 'unsupported-operation', 'External model connections are unavailable in the Mock runtime.');
  }
  const skill = optionalText(body.skill, 'skill');
  const skillVersion = integer(body.skillVersion, 'skillVersion');
  if (skillVersion !== undefined && !skill) throw invalid('skillVersion');
  return {
    query: text(body.query, 'query', 20_000), skill, skillVersion, system: optionalText(body.system, 'system', 20_000),
    sessionId: optionalText(body.sessionId, 'sessionId'), sessionTitle: optionalText(body.sessionTitle, 'sessionTitle'),
    agent: optionalText(body.agent, 'agent'), modelConfigId: optionalText(body.modelConfigId, 'modelConfigId'),
    timeoutMs: integer(body.timeoutMs, 'timeoutMs', { min: 1, max: 300_000 }),
  };
}

function parseReply(body: Record<string, unknown>): InteractionReply {
  const source = object(body.scope);
  let scope: ConsoleReplyScope;
  if (source.kind === 'agent-stream') scope = { kind: 'agent-stream', streamId: text(source.streamId, 'streamId') };
  else if (source.kind === 'generator') scope = { kind: 'generator', sessionId: text(source.sessionId, 'sessionId') };
  else throw invalid('scope');
  const requestId = text(body.requestId, 'requestId');
  if (body.kind === 'permission') {
    if (body.reply !== 'once' && body.reply !== 'always' && body.reply !== 'reject') throw invalid('reply');
    return { scope, requestId, kind: 'permission', reply: body.reply };
  }
  if (body.kind !== 'question') throw invalid('kind');
  if (body.reply === null) return { scope, requestId, kind: 'question', reply: null };
  if (!Array.isArray(body.reply) || body.reply.length > 64) throw invalid('reply');
  return { scope, requestId, kind: 'question', reply: body.reply.map(value => {
    if (!Array.isArray(value)) return [text(value, 'reply', 512)];
    if (value.length > 64) throw invalid('reply');
    return value.map(choice => text(choice, 'reply', 512));
  }) };
}

async function sendStream(res: ServerResponse, events: AsyncIterable<ConsoleEvent>) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no' });
  for await (const event of events) {
    if (res.destroyed) return;
    res.write('event: ' + event.event + '\ndata: ' + JSON.stringify(event.data) + '\n\n');
  }
  if (!res.destroyed) res.end();
}

export function createAgentRuntimeConsoleController(service: AgentRuntimeConsoleService, authorize: ProjectRequest, maxBodyBytes: number,
  replyToGenerator?: AgentRuntimeConsoleService['reply']) {
  async function read(req: IncomingMessage) {
    const bytes = await readJsonPayload(req, Math.min(maxBodyBytes, 128 * 1024), {
      unsupportedMedia: () => requestError('RUNTIME_MEDIA_UNSUPPORTED', 'unsupported-media', 'Submit uncompressed JSON.'),
      tooLarge: () => requestError('RUNTIME_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The runtime request exceeds the size limit.'),
    });
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw invalid('JSON');
    }
    return object(value);
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const settings = settingsPath.exec(url.pathname);
    if (settings && (req.method === 'GET' || req.method === 'PUT')) {
      const context = await authorize(req, settings[1], requestId);
      if (req.method === 'GET') {
        const refresh = url.searchParams.get('refresh');
        if (refresh !== null && refresh !== 'true' && refresh !== 'false') throw invalid('refresh');
        json(res, 200, await service.settings(context, refresh === 'true'));
      } else {
        const body = await read(req);
        if (Object.keys(body).length !== 1) throw invalid('runtimeId');
        json(res, 200, await service.setPreference(context, body.runtimeId === null ? null : text(body.runtimeId, 'runtimeId')));
      }
      return true;
    }

    if (req.method === 'GET' && url.pathname === '/v1/platform/background-tasks') {
      const query = url.searchParams;
      const context = await authorize(req, project(query.get('projectId')), requestId);
      const version = query.get('version');
      if (version !== null && !/^\d+$/.test(version)) throw invalid('version');
      json(res, 200, await service.background(context, {
        skill: optionalText(query.get('skill'), 'skill'), taskType: optionalText(query.get('taskType'), 'taskType'),
        version: integer(version === null ? undefined : Number(version), 'version'),
      }));
      return true;
    }

    const operation = req.method === 'POST' && agentPath.exec(url.pathname);
    if (!operation) return false;
    const body = await read(req);
    const caller = await authorize(req, project(body.projectId), requestId);
    const cancellation = new AbortController();
    res.once('close', () => { if (!res.writableEnded) cancellation.abort(); });
    const context = { ...caller, signal: cancellation.signal };
    const key = keyOf(req);
    if (operation[1] === 'respond') {
      const input = parseReply(body);
      const reply = input.scope.kind === 'generator' && replyToGenerator
        ? await replyToGenerator(context, input, key) : await service.reply(context, input, key);
      json(res, 200, reply);
    } else if (operation[1] === 'stream') {
      const interactionTimeoutMs = integer(body.interactionTimeoutMs, 'interactionTimeoutMs', { min: 1, max: 300_000 });
      await sendStream(res, await service.stream(context, { ...draft(body), interactionTimeoutMs }, key));
    } else {
      const policy = body.interactionPolicy ?? 'auto-deny';
      if (policy !== 'auto-allow' && policy !== 'auto-deny') throw invalid('interactionPolicy');
      json(res, 200, await service.run(context, { ...draft(body), interactionPolicy: policy }, key));
    }
    return true;
  };
}

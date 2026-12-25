import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AgentBackgroundTaskReader } from '../../../../../../packages/core/foundation/agent-runtime/interfaces/background-task-service';
import type { InteractiveAgentService, InteractionReply } from '../../../../../../packages/core/foundation/agent-runtime/interfaces/interactive-service';
import { ApplicationError } from '../../../../../../packages/core/foundation/common/errors/runtime';
import { json, readJsonPayload, type ProjectRequest } from '../../../http/shared/project-request';

function requestError(code: string, category: 'invalid-input' | 'unsupported-media' | 'payload-too-large' | 'unsupported-operation', message: string) {
  return new ApplicationError({ code, category, safeMessage: message, retryable: false });
}
const invalid = (field: string) => requestError('RUNTIME_INVALID_INPUT', 'invalid-input', 'Invalid runtime field: ' + field);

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

function parseReply(body: Record<string, unknown>): InteractionReply {
  const source = object(body.scope);
  if (source.kind !== 'generator') throw invalid('scope');
  const scope = { kind: 'generator' as const, sessionId: text(source.sessionId, 'sessionId') };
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

export function createPlatformOperationsController({
  background, replyToGenerator,
}: {
  background: AgentBackgroundTaskReader;
  replyToGenerator?: InteractiveAgentService['reply'];
}, authorize: ProjectRequest, maxBodyBytes: number) {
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
    if (req.method === 'GET' && url.pathname === '/v1/platform/background-tasks') {
      const query = url.searchParams;
      const context = await authorize(req, project(query.get('projectId')), requestId);
      const version = query.get('version');
      if (version !== null && !/^\d+$/.test(version)) throw invalid('version');
      json(res, 200, await background(context, {
        skill: optionalText(query.get('skill'), 'skill'), taskType: optionalText(query.get('taskType'), 'taskType'),
        version: integer(version === null ? undefined : Number(version), 'version'),
      }));
      return true;
    }

    if (!replyToGenerator || req.method !== 'POST' || url.pathname !== '/v1/platform/agent/respond') return false;
    const body = await read(req);
    const caller = await authorize(req, project(body.projectId), requestId);
    const cancellation = new AbortController();
    res.once('close', () => { if (!res.writableEnded) cancellation.abort(); });
    const context = { ...caller, signal: cancellation.signal };
    json(res, 200, await replyToGenerator(context, parseReply(body), keyOf(req)));
    return true;
  };
}

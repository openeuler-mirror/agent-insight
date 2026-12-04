import type { IncomingMessage, ServerResponse } from 'node:http';
import { TLSSocket } from 'node:tls';
import { modelProtocolPath, parseOfflineModelRequest } from '../../../../packages/core/foundation/task-model/task-model-input';
import type { CaptureModelService } from '../../../../packages/core/observation/interfaces/capture-model-service';
import { sendOfflineModelReply } from '../http/offline-model-reply';
import { observationError } from '../../../../packages/core/observation/validation/observation-errors';
import type { LangfuseTraceIntake, OpenCodeSkillSync } from '../../../../packages/core/observation/interfaces/collector-integration-service';
import { readOtlpPayload } from '../http/otlp-json';
import { json, readJsonBody, type ProjectRequest } from '../http/project-request';

function keys(req: IncomingMessage) {
  const header = req.headers.authorization;
  const first = req.headers['x-langfuse-public-key'];
  const second = req.headers['x-langfuse-secret-key'];
  const match = header && /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(header);
  if (match && first === undefined && second === undefined) {
    const pair = Buffer.from(match[1], 'base64').toString('utf8');
    const colon = pair.indexOf(':');
    if (colon > 0 && colon < pair.length - 1) return { publicKey: pair.slice(0, colon), secretKey: pair.slice(colon + 1) };
  }
  if (!header && typeof first === 'string' && typeof second === 'string' && first && second) {
    return { publicKey: first, secretKey: second };
  }
  throw observationError('LANGFUSE_AUTH_REQUIRED', 'unauthenticated', 'Provide Langfuse credentials.');
}

function secure(req: IncomingMessage) {
  if (req.socket instanceof TLSSocket && req.socket.encrypted) return true;
  const remote = req.socket.remoteAddress;
  return (remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1') &&
    req.headers['x-forwarded-proto'] === 'https';
}

export function createCollectorIntegrationController(options: {
  authorize: ProjectRequest;
  maxBytes: number;
  langfuse?: LangfuseTraceIntake;
  skills?: Pick<OpenCodeSkillSync, 'listManifest'> & Partial<Pick<OpenCodeSkillSync, 'syncVersion'>>;
  model?: CaptureModelService;
}) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/observation\/(langfuse\/api\/public\/otel\/v1\/traces|ingest\/sync\/(?:manifest|opencode)|model-proxy\/(?:chat\/completions|messages))$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, path] = match;
    if (path.startsWith('langfuse/')) {
      if (!options.langfuse || req.method !== 'POST') return false;
      if (!secure(req)) throw observationError('LANGFUSE_HTTPS_REQUIRED', 'forbidden', 'Use HTTPS for Langfuse ingest credentials.');
      const context = await options.langfuse.authenticate({ projectId, requestId, ...keys(req) });
      const { bytes, wire } = await readOtlpPayload(req, options.maxBytes, 'LANGFUSE_TRACE', { protobuf: true });
      json(res, 200, await options.langfuse.ingest(context, bytes, wire));
      return true;
    }
    if (path.startsWith('model-proxy/')) {
      const protocol = modelProtocolPath('v1/' + path.slice('model-proxy/'.length));
      if (!options.model || !protocol || req.method !== 'POST') return false;
      if (!req.headers.authorization) throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide project ingest credentials.');
      const context = await options.authorize(req, projectId, requestId);
      const input = parseOfflineModelRequest(await readJsonBody(req, options.maxBytes, 'OBSERVATION_MODEL_PROXY'));
      if (!input.model) throw observationError('OBSERVATION_MODEL_PROXY_INVALID', 'invalid-input', 'Provide a model name.');
      await sendOfflineModelReply(res, await options.model.forward(context, protocol, input));
      return true;
    }
    const manifest = path.endsWith('/manifest');
    const skills = options.skills;
    if (!skills || (manifest ? req.method !== 'GET' : req.method !== 'POST' || !skills.syncVersion)) return false;
    if (!req.headers.authorization) throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide project ingest credentials.');
    const context = await options.authorize(req, projectId, requestId);
    if (manifest) json(res, 200, await skills.listManifest(context));
    else if (skills.syncVersion) {
      const body = await readJsonBody(req, options.maxBytes, 'OPENCODE_SKILL_SYNC');
      if (!body || typeof body !== 'object' || !('skillId' in body) || !('version' in body) ||
        typeof body.skillId !== 'string' || typeof body.version !== 'string') {
        throw observationError('OPENCODE_SKILL_SYNC_INVALID', 'invalid-input', 'Provide a Skill identifier and version.');
      }
      json(res, 200, await skills.syncVersion(context, { skillId: body.skillId, version: body.version }));
    }
    return true;
  };
}

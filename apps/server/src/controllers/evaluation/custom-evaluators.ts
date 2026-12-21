import { evaluatorSkillPackageLimit } from '../../../../../packages/core/evaluation/interfaces/custom-evaluator-service';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  customEvaluatorError, parseCustomEvaluatorCollection, parseCustomEvaluatorPublication,
} from '../../../../../packages/core/evaluation/validation/custom-evaluator-input';
import type { CustomEvaluatorService } from '../../../../../packages/core/evaluation/interfaces/custom-evaluator-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

function revisionOf(req: IncomingMessage) {
  const input = req.headers['if-match'];
  const match = typeof input === 'string' ? /^(?:"(\d+)"|(\d+))$/.exec(input) : null;
  if (!match) throw customEvaluatorError('CUSTOM_EVALUATOR_IF_MATCH_REQUIRED', 'invalid-input', 'Provide the current collection revision in If-Match.');
  return match[1] ?? match[2];
}

function identifier(segment: string) {
  try {
    const decoded = decodeURIComponent(segment);
    if (decoded && !/[\u0000-\u001f\u007f/]/u.test(decoded)) return decoded;
  } catch (cause) {
    if (!(cause instanceof URIError)) throw cause;
  }
  throw customEvaluatorError('CUSTOM_EVALUATOR_INVALID_ID', 'invalid-input', 'Invalid custom evaluator ID.');
}

async function readSkillFiles(req: IncomingMessage, maxBodyBytes: number) {
  const contentType = req.headers['content-type'] ?? '';
  const malformed = () => customEvaluatorError('CUSTOM_EVALUATOR_MULTIPART_INVALID', 'invalid-input', 'Provide one valid multipart Skill directory.');
  if (!/^multipart\/form-data\s*;/i.test(contentType) ||
      (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
    throw customEvaluatorError('CUSTOM_EVALUATOR_MEDIA_UNSUPPORTED', 'unsupported-media', 'Provide uncompressed multipart form data.');
  }
  const tooLarge = () => customEvaluatorError('CUSTOM_EVALUATOR_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The Skill directory exceeds the size limit.');
  if (Number(req.headers['content-length']) > maxBodyBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += Buffer.byteLength(chunk);
    if (size > maxBodyBytes) throw tooLarge();
    chunks.push(chunk);
  }

  let data: FormData;
  try {
    data = await new Response(Uint8Array.from(Buffer.concat(chunks)), { headers: { 'Content-Type': contentType } }).formData();
  } catch {
    throw malformed();
  }
  const paths = data.getAll('paths');
  const entries = data.getAll('files');
  let extra = false;
  data.forEach((_, name) => { if (name !== 'files' && name !== 'paths') extra = true; });
  if (extra || !paths.length || paths.length > 256 || paths.length !== entries.length) throw malformed();
  return Promise.all(entries.map(async (file, i) => {
    const path = paths[i];
    if (typeof path !== 'string' || typeof file === 'string') throw malformed();
    return { path, bytes: new Uint8Array(await file.arrayBuffer()) };
  }));
}

export function createCustomEvaluatorController(service: CustomEvaluatorService, authorize: ProjectRequest, maxBodyBytes: number) {
  async function body(req: IncomingMessage) {
    const data = await readJsonPayload(req, maxBodyBytes, {
      unsupportedMedia: () => customEvaluatorError('CUSTOM_EVALUATOR_MEDIA_UNSUPPORTED', 'unsupported-media', 'Provide a JSON request body.'),
      tooLarge: () => customEvaluatorError('CUSTOM_EVALUATOR_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The evaluator request exceeds the size limit.'),
    });
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as unknown;
    } catch {
      throw customEvaluatorError('CUSTOM_EVALUATOR_INVALID_JSON', 'invalid-input', 'Invalid custom evaluator JSON.');
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const skill = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/user-evaluators\/(skill-imports(?:\/([^/]+)\/files)?|([^/]+)\/skills\/([^/]+)\/files)$/.exec(url.pathname);
    if (skill) {
      const [, projectId, resource, token, evaluatorId, name] = skill;
      const context = await authorize(req, projectId, requestId);
      const path = url.searchParams.get('path') ?? undefined;
      if (resource === 'skill-imports' && req.method === 'POST') {
        json(res, 201, await service.stageSkill(context, await readSkillFiles(req, evaluatorSkillPackageLimit + 1024 ** 2)));
      } else if (req.method === 'GET' && token) {
        json(res, 200, await service.readStagedSkill(context, identifier(token), path));
      } else if (req.method === 'GET' && evaluatorId && name) {
        json(res, 200, await service.readSavedSkill(context, identifier(evaluatorId), identifier(name), url.searchParams.get('version') ?? undefined, path));
      } else return false;
      return true;
    }
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/user-evaluators(?:\/([^/]+)\/(versions|publications))?$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, id, resource] = match;
    const operation = req.method + ' ' + (resource ?? 'collection');
    if (!['GET collection', 'PUT collection', 'GET versions', 'POST publications'].includes(operation)) return false;
    const context = await authorize(req, projectId, requestId);
    if (operation === 'GET collection') {
      json(res, 200, await service.list(context));
    } else if (operation === 'PUT collection') {
      const revision = revisionOf(req);
      json(res, 200, await service.replace(context, parseCustomEvaluatorCollection(await body(req)), revision));
    } else if (operation === 'GET versions') {
      json(res, 200, await service.versions(context, identifier(id), url.searchParams.get('version') ?? undefined));
    } else {
      const revision = revisionOf(req);
      json(res, 201, await service.publish(context, identifier(id), parseCustomEvaluatorPublication(await body(req)), revision));
    }
    return true;
  };
}

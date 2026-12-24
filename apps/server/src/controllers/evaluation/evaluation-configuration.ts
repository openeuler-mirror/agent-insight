import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WorkspaceContext } from '../../../../../packages/core/foundation/common/context/call-context';
import type { DocumentParser } from '../../../../../packages/core/foundation/common/shared-interfaces/document-parser';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import {
  evaluationOperationKey, invalidEvaluationRequest, requestError, requestItems, requestObject, requestText,
} from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import type { EvaluationConfigurationDraft, EvaluationConfigurationService } from '../../../../../packages/core/evaluation/interfaces/evaluation-configuration-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';
import { evaluationRequestId, readEvaluationRequest } from './evaluation-requests';

function integer(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) throw invalidEvaluationRequest();
  return value;
}

function optionalText(value: unknown, max = 20_000) {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.includes('\0') || value.length > max) throw invalidEvaluationRequest();
  return value;
}

function version(value: unknown) {
  return value === undefined || value === null ? value : integer(value, 0, Number.MAX_SAFE_INTEGER);
}

function points(value: unknown) {
  return value === undefined ? undefined : requestItems(value, 0, 1000).map(item => {
    const row = requestObject(item, ['content', 'weight']);
    if (typeof row.weight !== 'number' || !Number.isFinite(row.weight)) throw invalidEvaluationRequest();
    return { content: requestText(row.content, 20_000), weight: row.weight };
  });
}

function parseConfiguration(data: unknown, importFields = false): EvaluationConfigurationDraft {
  const allowed = ['datasetType', 'query', 'skill', 'skillVersion', 'expectedSkills', 'standardAnswer', 'documentContent'];
  if (importFields) allowed.push('routingIntent', 'routingAnchors', 'rootCauses', 'keyActions');
  const row = requestObject(data, allowed);
  const { datasetType } = row;
  if (datasetType !== 'routing' && datasetType !== 'outcome' && datasetType !== 'combined') throw invalidEvaluationRequest();
  return { datasetType, query: row.query === null ? null : optionalText(row.query), skill: row.skill === undefined ? undefined : requestText(row.skill),
    skillVersion: version(row.skillVersion),
    expectedSkills: row.expectedSkills === undefined ? undefined : requestItems(row.expectedSkills, 0, 100).map(item => {
      const expected = requestObject(item, ['skill', 'version']);
      const selected = version(expected.version);
      if (selected === undefined) throw invalidEvaluationRequest();
      return { skill: requestText(expected.skill), version: selected };
    }),
    standardAnswer: optionalText(row.standardAnswer), documentContent: optionalText(row.documentContent, maxDocumentCharacters),
    routingIntent: row.routingIntent === null ? null : optionalText(row.routingIntent),
    routingAnchors: row.routingAnchors === undefined ? undefined : requestItems(row.routingAnchors, 0, 1000).map(item => requestText(item)),
    rootCauses: points(row.rootCauses), keyActions: points(row.keyActions),
  };
}

const maxDocumentCharacters = 512 * 1024;

async function readConfigurationForm(req: IncomingMessage, maxBytes: number, context: WorkspaceContext, parser: DocumentParser) {
  const contentType = req.headers['content-type'] ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) return readEvaluationRequest(req, maxBytes);
  const tooLarge = () => requestError('EVALUATION_CONFIG_TOO_LARGE', 'payload-too-large', '评测配置文件超过大小限制。');
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') {
    throw requestError('EVALUATION_CONFIG_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的评测配置文件。');
  }
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += Buffer.byteLength(chunk);
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  try {
    const form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': contentType } }).formData();
    const fields = new Map<string, unknown>();
    const formEntries: [string, string | Blob][] = [];
    form.forEach((value, key) => formEntries.push([key, value]));
    for (const [name, data] of formEntries) {
      if (fields.has(name) || (name === 'document') !== (typeof data !== 'string')) throw invalidEvaluationRequest();
      switch (name) {
        case 'document': {
          if (typeof data === 'string') throw invalidEvaluationRequest();
          const { content } = await parser.parse(context, { filename: data instanceof File ? data.name : '',
            mediaType: data.type, bytes: new Uint8Array(await data.arrayBuffer()) });
          if (content.length > maxDocumentCharacters) throw tooLarge();
          fields.set(name, content);
          break;
        }
        case 'expectedSkills': fields.set(name, JSON.parse(data as string)); break;
        case 'skillVersion': fields.set(name, data === '' || data === 'null' ? null : Number(data)); break;
        default: fields.set(name, data);
      }
    }
    if (!fields.has('document') || fields.has('documentContent')) throw invalidEvaluationRequest();
    const documentContent = fields.get('document');
    fields.delete('document');
    return { ...Object.fromEntries(fields), documentContent };
  } catch (error) {
    if (error instanceof ApplicationError && error.definition.category !== 'invalid-content') throw error;
    throw invalidEvaluationRequest();
  }
}

export function createEvaluationConfigurationController(app: EvaluationConfigurationService, authorize: ProjectRequest, maxBytes: number,
  parser: DocumentParser,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const route = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(config(?:\/(?:create|reparse|backfill-routing))?|configs\/([^/]+)\/status)$/.exec(url.pathname);
    if (!route) return false;
    const [, projectId, path, id] = route;
    const action = req.method + ' ' + (id ? 'status' : path);
    if (!['GET config', 'POST config', 'POST config/create', 'POST config/reparse', 'POST config/backfill-routing', 'GET status'].includes(action)) return false;
    const context = await authorize(req, projectId, requestId);
    const key = () => evaluationOperationKey(req.headers['idempotency-key']);
    const read = () => readEvaluationRequest(req, maxBytes);
    switch (action) {
      case 'GET config': json(res, 200, await app.list(context)); break;
      case 'GET status': json(res, 200, await app.read(context, evaluationRequestId(id))); break;
      case 'POST config': {
        const { configs } = requestObject(await read(), ['configs']);
        await app.replace(context, requestItems(configs, 0, 1000).map(item => parseConfiguration(item, true)), key());
        json(res, 200, { success: true });
        break;
      }
      case 'POST config/create':
        json(res, 202, await app.create(context, parseConfiguration(await readConfigurationForm(req, maxBytes, context, parser)), key()));
        break;
      case 'POST config/reparse': {
        const { id } = requestObject(await read(), ['id']);
        await app.reparse(context, requestText(id), key());
        json(res, 202, { success: true });
        break;
      }
      case 'POST config/backfill-routing': {
        const { limit = 10, concurrency = 3, includeCompleted = false, allUsers = false } =
          requestObject(await read(), ['limit', 'concurrency', 'includeCompleted', 'allUsers']);
        if (typeof includeCompleted !== 'boolean' || typeof allUsers !== 'boolean') throw invalidEvaluationRequest();
        json(res, 200, await app.backfill(context, { limit: integer(limit, 1, 50), concurrency: integer(concurrency, 1, 4),
          includeCompleted, allUsers }, key()));
        break;
      }
    }
    return true;
  };
}

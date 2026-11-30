import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  invalidTaskModelInput, modelProtocolPath, parseOfflineModelRequest, parseTaskModelStart, taskModelError,
} from '../../../../packages/core/foundation/task-model/task-model-input';
import type { DocumentParser, TaskModelProxyService, UploadedDocument } from '../../../../packages/core/foundation/task-model/task-model-service';
import { sendOfflineModelReply } from '../http/offline-model-reply';
import { json, readJsonBody, type ProjectRequest } from '../http/project-request';

async function readDocument(req: IncomingMessage, maxBodyBytes: number): Promise<UploadedDocument> {
  const contentType = req.headers['content-type'] ?? '';
  const encoding = req.headers['content-encoding'];
  if (!/^multipart\/form-data\s*;/i.test(contentType) || (encoding && encoding !== 'identity')) {
    throw taskModelError('DOCUMENT_UPLOAD_MEDIA_UNSUPPORTED', 'unsupported-media', 'Upload a multipart document.');
  }
  const tooLarge = () => taskModelError('DOCUMENT_UPLOAD_TOO_LARGE', 'payload-too-large', 'The document upload exceeds the size limit.');
  if (Number(req.headers['content-length']) > maxBodyBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) throw tooLarge();
    chunks.push(chunk);
  }
  const invalid = () => taskModelError('DOCUMENT_UPLOAD_INVALID', 'invalid-input', 'Upload exactly one document file.');
  let form: FormData;
  try { form = await new Response(Uint8Array.from(Buffer.concat(chunks, size)), { headers: { 'content-type': contentType } }).formData(); }
  catch { throw invalid(); }
  let fields = 0;
  form.forEach(() => fields++);
  const file = form.get('document');
  if (fields !== 1 || !file || typeof file === 'string') throw invalid();
  return { filename: file.name, mediaType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
}

function decode(value: string) {
  try { return decodeURIComponent(value); } catch { throw invalidTaskModelInput(); }
}

function taskIdentifier(value: string) {
  const taskId = decode(value);
  if (!taskId.trim() || taskId.length > 256 || /[\u0000-\u001f\u007f/\\]/.test(taskId)) throw invalidTaskModelInput();
  return taskId;
}

export function createTaskModelController({
  taskProxy, documents, authorize, authorizeTask = authorize, maxBodyBytes,
}: {
  taskProxy?: TaskModelProxyService;
  documents: DocumentParser;
  authorize: ProjectRequest;
  authorizeTask?: ProjectRequest;
  maxBodyBytes: number;
}) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string): Promise<boolean> => {
    if (req.method !== 'POST') return false;
    const match = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/platform\/(.+)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, route] = match;
    if (route === 'document-parsing') {
      const context = await authorize(req, projectId, requestId);
      const document = await readDocument(req, maxBodyBytes);
      json(res, 200, await documents.parse(context, document));
      return true;
    }
    const command = /^task-proxy\/([^/]+)\/(.+)$/.exec(route);
    if (!command || !taskProxy) return false;
    const action = decode(command[2]);
    const path = modelProtocolPath(action);
    if (action !== 'start' && action !== 'end' && !path) return false;
    if (!/^Bearer [^\s]+$/i.test(req.headers.authorization ?? '')) {
      throw taskModelError('AUTH_REQUIRED', 'unauthenticated', 'A task capture credential is required.');
    }
    const caller = await authorizeTask(req, projectId, requestId);
    const cancellation = new AbortController();
    res.once('close', () => cancellation.abort());
    const context = { ...caller, signal: cancellation.signal };
    const taskId = taskIdentifier(command[1]);
    if (action === 'start') {
      const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || !!req.headers['transfer-encoding'];
      const input = hasBody ? parseTaskModelStart(await readJsonBody(req, maxBodyBytes, 'TASK_MODEL')) : {};
      json(res, 200, await taskProxy.start(context, taskId, input));
    } else if (action === 'end') {
      json(res, 200, await taskProxy.complete(context, taskId));
    } else if (path) {
      const input = parseOfflineModelRequest(await readJsonBody(req, maxBodyBytes, 'TASK_MODEL'));
      await sendOfflineModelReply(res, await taskProxy.forward(context, taskId, path, input));
    }
    return true;
  };
}

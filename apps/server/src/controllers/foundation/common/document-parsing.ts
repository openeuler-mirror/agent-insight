import type { IncomingMessage, ServerResponse } from 'node:http';
import { documentError } from '../../../../../../packages/core/foundation/common/document-parser';
import type { DocumentParser, UploadedDocument } from '../../../../../../packages/core/foundation/common/shared-interfaces/document-parser';
import { json, type ProjectRequest } from '../../../http/shared/project-request';

async function readDocument(req: IncomingMessage, maxBodyBytes: number): Promise<UploadedDocument> {
  const contentType = req.headers['content-type'] ?? '';
  const encoding = req.headers['content-encoding'];
  if (!/^multipart\/form-data\s*;/i.test(contentType) || (encoding && encoding !== 'identity')) {
    throw documentError('DOCUMENT_UPLOAD_MEDIA_UNSUPPORTED', 'unsupported-media', 'Upload a multipart document.');
  }
  const tooLarge = () => documentError('DOCUMENT_UPLOAD_TOO_LARGE', 'payload-too-large', 'The document upload exceeds the size limit.');
  if (Number(req.headers['content-length']) > maxBodyBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) throw tooLarge();
    chunks.push(chunk);
  }
  const invalid = () => documentError('DOCUMENT_UPLOAD_INVALID', 'invalid-input', 'Upload exactly one document file.');
  let form: FormData;
  try { form = await new Response(Uint8Array.from(Buffer.concat(chunks, size)), { headers: { 'content-type': contentType } }).formData(); }
  catch { throw invalid(); }
  let fields = 0;
  form.forEach(() => fields++);
  const file = form.get('document');
  if (fields !== 1 || !file || typeof file === 'string') throw invalid();
  return { filename: file.name, mediaType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
}

export function createDocumentParsingController({ documents, authorize, maxBodyBytes }: {
  documents: DocumentParser;
  authorize: ProjectRequest;
  maxBodyBytes: number;
}) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string): Promise<boolean> => {
    if (req.method !== 'POST') return false;
    const match = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/platform\/document-parsing$/.exec(url.pathname);
    if (!match) return false;
    const context = await authorize(req, match[1], requestId);
    const document = await readDocument(req, maxBodyBytes);
    json(res, 200, await documents.parse(context, document));
    return true;
  };
}

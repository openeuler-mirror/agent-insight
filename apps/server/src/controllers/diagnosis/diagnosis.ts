import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  diagnosisError, diagnosisIdentifier, diagnosisInput, diagnosisQuestion, diagnosisSessionInput,
} from '../../../../../packages/core/diagnosis/validation/diagnosis-input';
import type { DiagnosisAnswer, DiagnosisRunService, ScopedDiagnosisService } from '../../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

const projectRoute = /^\/v1\/projects\/([a-zA-Z0-9_-]+)(\/diagnosis\/.*)$/;
const runRoute = /^\/diagnosis\/runs\/([^/]+)$/;

async function readBody(req: IncomingMessage, maxBytes: number) {
  const bytes = await readJsonPayload(req, maxBytes, {
    unsupportedMedia: () => diagnosisError('DIAGNOSIS_UNSUPPORTED_MEDIA', 'unsupported-media', 'Submit an uncompressed JSON request.'),
    tooLarge: () => diagnosisError('DIAGNOSIS_REQUEST_TOO_LARGE', 'payload-too-large', 'The diagnosis request exceeds the size limit.'),
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw diagnosisError('DIAGNOSIS_INVALID_JSON', 'invalid-input', 'The request body is not valid JSON.');
  }
}

function idempotencyKey(req: IncomingMessage) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(key) || key.includes(',')) {
    throw diagnosisError('DIAGNOSIS_INVALID_IDEMPOTENCY_KEY', 'invalid-input', 'Submit a valid Idempotency-Key header.');
  }
  return key;
}

function stream(res: ServerResponse, answer: DiagnosisAnswer) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  for (const delta of answer.chunks) {
    res.write('event: text\ndata: ' + JSON.stringify({ delta }) + '\n\n');
  }
  res.end('event: done\ndata: ' + JSON.stringify({ sessionId: answer.sessionId, output: answer.chunks.join('') }) + '\n\n');
}

export function createDiagnosisController(
  service: ScopedDiagnosisService | (DiagnosisRunService & Pick<ScopedDiagnosisService, 'matchesRunId'>), authorize: ProjectRequest, maxBodyBytes = 128 * 1024,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = projectRoute.exec(url.pathname);
    if (!match) return false;
    const [, projectId, path] = match;
    if (req.method === 'POST' && path === '/diagnosis/runs') {
      const context = await authorize(req, projectId, requestId);
      const key = idempotencyKey(req);
      json(res, 202, await service.startRun(context, diagnosisInput(await readBody(req, maxBodyBytes)), key));
      return true;
    }
    const run = runRoute.exec(path);
    if (req.method === 'GET' && run && service.matchesRunId(run[1])) {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, await service.getRun(context, diagnosisIdentifier(run[1], 'diagnosis run ID')));
      return true;
    }
    if (!('matchesExecutionId' in service)) return false;
    if (path === '/diagnosis/sessions' && req.method === 'GET') {
      const query = url.searchParams.get('executionId');
      if (query && !service.matchesExecutionId(query)) return false;
      const context = await authorize(req, projectId, requestId);
      const requestedSession = url.searchParams.get('sessionId');
      const history = url.searchParams.get('includeHistory');
      const summaries = url.searchParams.get('includeSummaries');
      if ([history, summaries].some(value => value !== null && value !== 'true' && value !== 'false')) {
        throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Set includeHistory and includeSummaries to true or false.');
      }
      json(res, 200, await service.getConversation(context, diagnosisIdentifier(query, 'execution ID'), {
        sessionId: requestedSession === null ? undefined : diagnosisIdentifier(requestedSession, 'session ID'),
        includeHistory: history === 'true',
        includeSummaries: summaries === 'true',
      }));
      return true;
    }
    if (path === '/diagnosis/sessions' && req.method === 'POST') {
      const context = await authorize(req, projectId, requestId);
      const { executionId, newSession } = diagnosisSessionInput(await readBody(req, maxBodyBytes));
      const session = newSession ? await service.createSession(context, executionId, idempotencyKey(req))
        : await service.ensureSession(context, executionId);
      json(res, 201, { session });
      return true;
    }
    if (path === '/diagnosis/streams' && req.method === 'POST') {
      const context = await authorize(req, projectId, requestId);
      const key = idempotencyKey(req);
      stream(res, await service.ask(context, diagnosisQuestion(await readBody(req, maxBodyBytes)), key));
      return true;
    }
    return false;
  };
}

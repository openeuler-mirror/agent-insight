import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TraceDiagnosisService, DebugResult, SkillsResult } from '../../../../../packages/core/diagnosis/interfaces/execution-diagnosis-service';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

const projectRoute = /^\/v1\/projects\/([a-zA-Z0-9_-]+)(\/.*)$/;
const executionRoute = /^\/diagnosis\/executions\/([^/]+)\/(trace-diagnosis(?:\/skills-analysis)?|analyze-match)$/;
const diagnosisRoute = /^\/diagnosis\/runs\/([^/]+)$/;

function invalid(message: string, code = 'TRACE_DIAGNOSIS_INVALID_REQUEST') {
  return new ApplicationError({ code, category: 'invalid-input', safeMessage: message, retryable: false });
}

async function readBody(req: IncomingMessage, maxBodyBytes: number): Promise<Record<string, unknown>> {
  const bytes = await readJsonPayload(req, maxBodyBytes, {
    unsupportedMedia: () => new ApplicationError({
      code: 'TRACE_DIAGNOSIS_UNSUPPORTED_MEDIA', category: 'unsupported-media', safeMessage: 'Submit an uncompressed JSON request.', retryable: false,
    }),
    tooLarge: () => new ApplicationError({
      code: 'TRACE_DIAGNOSIS_REQUEST_TOO_LARGE', category: 'payload-too-large', safeMessage: 'The request exceeds the size limit.', retryable: false,
    }),
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalid('The request body is not valid JSON.', 'TRACE_DIAGNOSIS_INVALID_JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid('Submit a JSON object.');
  return parsed as Record<string, unknown>;
}

function identifier(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) {
    throw invalid('The execution identifier is invalid.');
  }
  return value;
}

function decodeId(value: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw invalid('The execution identifier is invalid.');
  }
  return identifier(decoded);
}

function requireKey(req: IncomingMessage) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(key) || key.includes(',')) {
    throw invalid('Submit a valid Idempotency-Key header.', 'TRACE_DIAGNOSIS_INVALID_IDEMPOTENCY_KEY');
  }
  return key;
}

function submitReply(res: ServerResponse, result: DebugResult | SkillsResult) {
  const status = result.row?.status;
  json(res, status === 'pending' || status === 'running' ? 202 : 200, result);
}

interface DemoExecution {
  readonly executionId: string;
  readonly taskId: string;
  readonly timestamp: string;
  readonly status: 'evaluating' | 'passed' | 'failed' | 'unscored';
}

interface TraceDiagnosisRoutes {
  readonly demoExecution?: DemoExecution;
  readonly acceptsDiagnosisId?: (runId: string) => boolean;
}

function isDemoExecutionQuery(url: URL, demo: DemoExecution) {
  const { searchParams } = url;
  const executionId = searchParams.get('executionId');
  const taskId = searchParams.get('taskId');
  return (executionId === demo.executionId && (taskId === null || taskId === demo.taskId)) ||
    (executionId === null && taskId === demo.taskId);
}

export function createTraceDiagnosisController(
  service: TraceDiagnosisService, authorize: ProjectRequest, maxBodyBytes = 4 * 1024 ** 2,
  { demoExecution, acceptsDiagnosisId }: TraceDiagnosisRoutes = {},
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const project = projectRoute.exec(url.pathname);
    if (!project) return false;
    const [, projectId, path] = project;
    if (req.method === 'GET' && path === '/observation/observation-data' && demoExecution && isDemoExecutionQuery(url, demoExecution)) {
      await authorize(req, projectId, requestId);
      json(res, 200, { items: [demoExecution] });
      return true;
    }
    if (req.method === 'GET' && path === '/diagnosis/sessions' && url.searchParams.get('executionId') === demoExecution?.executionId) {
      await authorize(req, projectId, requestId);
      json(res, 200, { session: null, messages: [] });
      return true;
    }
    if (req.method === 'POST' && path === '/diagnosis/runs/from-trace') {
      const context = await authorize(req, projectId, requestId);
      const { executionId, generatedAt } = await readBody(req, maxBodyBytes);
      if (typeof generatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(generatedAt) || !Number.isFinite(Date.parse(generatedAt))) {
        throw invalid('Submit the generation timestamp from the debug report.');
      }
      json(res, 201, await service.importReport(context, identifier(executionId), generatedAt));
      return true;
    }
    const diagnosis = diagnosisRoute.exec(path);
    if (req.method === 'GET' && diagnosis && (acceptsDiagnosisId?.(diagnosis[1]) ?? true)) {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, await service.getImportedDiagnosis(context, decodeId(diagnosis[1])));
      return true;
    }

    const route = executionRoute.exec(path);
    if (!route || !req.method) return false;
    const [, encodedExecutionId, action] = route;
    if (!['GET', 'POST'].includes(req.method) && !(req.method === 'DELETE' && action === 'trace-diagnosis')) return false;
    const context = await authorize(req, projectId, requestId);
    const executionId = decodeId(encodedExecutionId);

    if (req.method === 'DELETE') {
      await service.deleteDebug(context, executionId);
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    if (action === 'analyze-match') {
      if (req.method === 'GET') {
        json(res, 200, await service.getAnalysisMatch(context, executionId));
      } else {
        const { mode } = await readBody(req, maxBodyBytes);
        if (mode !== 'compare' && mode !== 'dynamic') throw invalid('Use compare or dynamic workflow analysis.');
        json(res, 200, await service.runAnalysisMatch(context, executionId, mode));
      }
      return true;
    }
    const skills = action === 'trace-diagnosis/skills-analysis';
    if (req.method === 'GET') {
      json(res, 200, skills ? await service.getSkills(context, executionId) : await service.getDebug(context, executionId));
      return true;
    }
    const key = requireKey(req);
    const { force } = await readBody(req, maxBodyBytes);
    if (typeof force !== 'boolean') throw invalid('The force setting must be a boolean.');
    submitReply(res, skills
      ? await service.submitSkills(context, executionId, { force, key })
      : await service.submitDebug(context, executionId, { force, key }));
    return true;
  };
}

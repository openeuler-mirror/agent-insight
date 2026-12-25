import { experimentCaseQuery } from './experiment-management';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  invalidWorkbench, workbenchCaseIds, workbenchError, workbenchExperimentCommand, workbenchObject,
  workbenchOperationKey, workbenchOptionalText, workbenchStaticCommand, workbenchText, workbenchVersion,
} from '../../../../../packages/core/evaluation/validation/workbench-evaluation-input';
import type { ExperimentFeedbackService } from '../../../../../packages/core/evaluation/interfaces/experiment-feedback-service';
import type { GrayscaleTaskDraft } from '../../../../../packages/core/evaluation/interfaces/grayscale-task-service';
import { evaluationPage } from './evaluation-requests';
import type { RetiredRepairService, WorkbenchComparisonService, WorkbenchService, WorkbenchExecutionCommand } from '../../../../../packages/core/evaluation/interfaces/workbench-evaluation-service';
import type { CallContext } from '../../../../../packages/core/foundation/common/context/call-context';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

function pathText(value: string) {
  try {
    return workbenchText(decodeURIComponent(value));
  } catch {
    throw invalidWorkbench();
  }
}

function operationKey(req: IncomingMessage) {
  return workbenchOperationKey(req.headers['idempotency-key']);
}

async function requestBody(req: IncomingMessage, maxBytes: number) {
  const bytes = await readJsonPayload(req, maxBytes, {
    unsupportedMedia: () => workbenchError('WORKBENCH_UNSUPPORTED_MEDIA', 'Provide a JSON request body.', 'unsupported-media'),
    tooLarge: () => workbenchError('WORKBENCH_REQUEST_TOO_LARGE', 'The workbench request exceeds the size limit.', 'payload-too-large'),
  });
  try {
    return workbenchObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    throw invalidWorkbench();
  }
}

function execCommand(body: Record<string, unknown>): WorkbenchExecutionCommand {
  const action = body.action;
  if (action === 'abort') return { action };
  if (action === 'start' || action === 'evaluate') return { action, caseIds: workbenchCaseIds(body.caseIds) };
  if ((action === 'retry-run' || action === 'retry-execution') && (body.side === 'a' || body.side === 'b') &&
      typeof body.runIndex === 'number' && Number.isSafeInteger(body.runIndex) && body.runIndex > 0) {
    return { action, side: body.side, runIndex: body.runIndex, caseId: workbenchText(body.caseId) };
  }
  throw invalidWorkbench();
}

function parseGrayscaleDraft(data: Record<string, unknown>): GrayscaleTaskDraft {
  const source = workbenchObject(data.source);
  const ref = Array.isArray(data.evaluators) && data.evaluators.length > 0 && data.evaluators.length <= 50 && data.evaluators.map(value => {
    const row = workbenchObject(value);
    return { key: workbenchText(row.key), version: workbenchText(row.version) };
  });
  if (!ref || typeof data.autoEval !== 'boolean') throw invalidWorkbench();
  const { versionA, versionB } = data;
  if ((versionA !== null && (typeof versionA !== 'number' || !Number.isSafeInteger(versionA) || versionA < 1)) ||
      typeof versionB !== 'number' || !Number.isSafeInteger(versionB) || versionB < 1) throw invalidWorkbench();
  const description = data.taskDescription === '' ? '' : workbenchOptionalText(data.taskDescription, 1000);
  const common = { taskName: workbenchText(data.taskName, 120), taskDescription: description,
    skillName: workbenchText(data.skillName), versionA, versionB, evaluators: ref, autoEval: data.autoEval };
  if (source.kind === 'dataset') {
    const dataset = workbenchObject(source.dataset);
    return { ...common, source: { kind: 'dataset', executionTarget: workbenchText(source.executionTarget),
      dataset: { id: workbenchText(dataset.id), revision: workbenchText(dataset.revision), digest: workbenchText(dataset.digest) } } };
  }
  if (source.kind !== 'trace' || !Array.isArray(source.traces) || !source.traces.length || source.traces.length > 100) throw invalidWorkbench();
  const traces = source.traces.map(value => {
    const row = workbenchObject(value);
    const traceId = workbenchText(row.traceId);
    if (!/^[0-9a-f]{32}$/.test(traceId)) throw invalidWorkbench();
    return { traceId, revision: workbenchText(row.revision) };
  });
  if (new Set(traces.map(trace => trace.traceId)).size !== traces.length) throw invalidWorkbench();
  return { ...common, source: { kind: 'trace', traces } };
}

type WorkbenchRoute = {
  method: string;
  path: RegExp;
  query?: (input: URLSearchParams) => boolean;
  handle: (context: CallContext, args: string[], req: IncomingMessage, query: URLSearchParams) => Promise<readonly [number, unknown] | undefined>;
};

type FixtureOperations = 'findWatchTrace' | 'generateTriggerDataset' |
  'createGrayscaleTask' | 'listGrayscaleTasks' | 'executionDetails' | 'execute' | 'updateExecution';

export type WorkbenchControllerService = Omit<WorkbenchService, FixtureOperations> &
  Partial<Pick<WorkbenchService, FixtureOperations> & WorkbenchComparisonService & RetiredRepairService>;

export function createWorkbenchEvaluationController(
  service: WorkbenchControllerService, authorize: ProjectRequest, maxBodyBytes: number,
  scope: { ids: Record<'dataset' | 'experiment' | 'execution' | 'watchTrace', string>; skillName?: string; native?: boolean },
  feedback?: Pick<ExperimentFeedbackService, 'withScoreAdjustments'>,
) {
  const read = (req: IncomingMessage) => requestBody(req, maxBodyBytes);
  const readEmptyCommand = async (req: IncomingMessage) => {
    if (!req.headers['transfer-encoding'] && !Number(req.headers['content-length'])) return;
    if (Object.keys(await read(req)).length) throw invalidWorkbench();
  };
  const skillNamespace = '/evaluation/skill-workbench/skills/([^/]+)';
  const staticPath = new RegExp('^' + skillNamespace + '/versions/([^/]+)/evaluations$');
  const experimentsPath = new RegExp('^' + skillNamespace + '/experiments$');
  const experimentPath = '^/evaluation/experiments/(' + scope.ids.experiment + '[^/]+)';
  const executionPath = new RegExp('^/diagnosis/grayscale-tasks/(' + scope.ids.execution + '[^/]+)$');
  const skillPath = '(' + (scope.native ? '[^/]+' : scope.skillName) + ')';
  const unavailable = () => workbenchError('WORKBENCH_CAPABILITY_UNAVAILABLE', 'This Workbench action is unavailable.', 'unsupported-operation');
  const routes: readonly WorkbenchRoute[] = [
    { method: 'GET', path: /^\/optimization\/skill-opt\/sessions\/(wb-native-repair-[a-f0-9]{64})$/, async handle(context, [id]) {
      if (service.getRetiredRepair) return [200, { session: await service.getRetiredRepair(context, id) }];
    } },
    { method: 'GET', path: new RegExp('^/observation/traces/(' + scope.ids.watchTrace + '[0-9a-f]{16})$'), async handle(context, [id]) {
      if (!service.findWatchTrace) return;
      const trace = await service.findWatchTrace(context, id);
      if (trace) return [200, trace];
    } },
    { method: 'GET', path: staticPath, async handle(context, [name, version], _req, query) {
      if (query.has('sessionId')) throw invalidWorkbench();
      return [200, await service.getStaticEvaluation(context, { name, version: workbenchVersion(version) })];
    } },
    { method: 'POST', path: staticPath, async handle(context, [name, version], req) {
      const key = operationKey(req);
      const { force } = workbenchStaticCommand(await read(req));
      const data = await service.runStaticEvaluation(context, { name, version: workbenchVersion(version) }, force, key);
      return [data.kind === 'running' ? 202 : 200, data];
    } },
    { method: 'GET', path: experimentsPath, async handle(context, [name], _req, query) {
      const version = workbenchVersion(query.get('version'));
      return [200, await service.listExperiments(context, { name, version }, workbenchOptionalText(query.get('reuseFromExperimentId') ?? undefined))];
    } },
    { method: 'POST', path: experimentsPath, async handle(context, [name], req) {
      const key = operationKey(req);
      const { asset, draft } = workbenchExperimentCommand(name, await read(req));
      return [201, await service.createExperiment(context, asset, draft, key)];
    } },
    { method: 'POST', path: new RegExp('^' + skillNamespace + '/trigger-datasets$'), async handle(context, [name], req) {
      const key = operationKey(req);
      const body = await read(req);
      if (!service.generateTriggerDataset) throw unavailable();
      const version = body.skillVersion;
      if (version !== undefined && (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)) throw invalidWorkbench();
      return [201, { dataset: await service.generateTriggerDataset(context, name,
        workbenchOptionalText(body.modelConfigId), key, workbenchOptionalText(body.datasetName, 50), version) }];
    } },
    { method: 'GET', path: new RegExp('^/evaluation/datasets/(' + scope.ids.dataset + '[^/]+)$'), async handle(context, [id], _req, query) {
      const dataset = await service.getDataset(context, id, workbenchOptionalText(query.get('revision') ?? undefined));
      return [200, dataset];
    } },
    { method: 'GET', path: new RegExp('^/optimization/skills/' + skillPath + '/versions/([^/]+)$'), async handle(context, [name, version], _req, query) {
      if (scope.native) return;
      return [200, await service.getSkillVersion(context, name, workbenchVersion(version), query.get('includeFiles') === 'true')];
    } },
    { method: 'PATCH', path: new RegExp(experimentPath + '$'), async handle(context, [id], req) {
      const body = await read(req);
      if (Object.keys(body).length !== 1) throw invalidWorkbench();
      if (body.watchMode === false) return [200, await service.stopWatch(context, id)];
      if (body.name !== undefined) return [200, await service.renameExperiment(context, id, workbenchText(body.name, 120))];
      throw invalidWorkbench();
    } },
    { method: 'GET', path: new RegExp(experimentPath + '$'), async handle(context, [id], _req, query) {
      const management = await service.experimentCases(context, id, workbenchOptionalText(query.get('caseId') ?? undefined), experimentCaseQuery(query));
      return [200, feedback ? { ...management, results: await feedback.withScoreAdjustments(context, id, management.results) } : management];
    } },
    { method: 'GET', path: /^\/evaluation\/experiments\/cancellations$/, async handle(context, [], _req, query) {
      return [200, await service.listPendingCancellations(context, evaluationPage(query))];
    } },
    { method: 'DELETE', path: new RegExp(experimentPath + '$'), async handle(context, [id]) {
      return [200, await service.deleteExperiment(context, id)];
    } },
    { method: 'POST', path: new RegExp(experimentPath + '/cases$'), async handle(context, [id], req) {
      const { cases } = await read(req);
      if (!Array.isArray(cases) || !cases.length || cases.length > 100) throw invalidWorkbench();
      const input = cases.map(item => {
        const row = workbenchObject(item);
        if (Object.keys(row).some(key => !['caseId', 'traceId', 'revision', 'spanId', 'referenceOutput'].includes(key))) throw invalidWorkbench();
        const traceId = workbenchText(row.traceId);
        const revision = workbenchText(row.revision);
        const spanId = workbenchText(row.spanId);
        if (!/^[0-9a-f]{32}$/.test(traceId) || !/^[0-9a-f]{16}$/.test(spanId)) throw invalidWorkbench();
        const reference = row.referenceOutput;
        if (reference !== undefined && (typeof reference !== 'string' || reference.length > 200_000)) throw invalidWorkbench();
        return { caseId: workbenchText(row.caseId), traceId, revision, spanId, referenceOutput: reference };
      });
      return [201, await service.appendCases(context, id, input, operationKey(req))];
    } },
    { method: 'POST', path: new RegExp(experimentPath + '/rescan$'), async handle(context, [id], req) {
      await readEmptyCommand(req);
      return [200, await service.rescan(context, id, operationKey(req))];
    } },
    { method: 'POST', path: new RegExp(experimentPath + '/results/([^/]+)/retry$'), async handle(context, [id, resultId], req) {
      await readEmptyCommand(req);
      return [202, await service.retryResult(context, id, resultId, operationKey(req))];
    } },
    { method: 'POST', path: new RegExp(experimentPath + '/cases/([^/]+)/retry$'), async handle(context, [id, caseId], req) {
      if (!service.retryComparisonCase) return;
      await readEmptyCommand(req);
      return [202, await service.retryComparisonCase(context, id, caseId, operationKey(req))];
    } },
    { method: 'GET', path: new RegExp(experimentPath + '/report$'), async handle(context, [id]) {
      return [200, await service.reportExperiment(context, id)];
    } },
    { method: 'POST', path: new RegExp(experimentPath + '/runs$'), async handle(context, [id], req) {
      return [202, await service.startExperiment(context, id, operationKey(req))];
    } },
    { method: 'PUT', path: new RegExp(experimentPath + '/cancellation$'), async handle(context, [id]) {
      return [200, await service.cancelExperiment(context, id)];
    } },
    { method: 'POST', path: new RegExp(experimentPath + '/copies$'), async handle(context, [id], req) {
      return [202, await service.copyExperiment(context, id, operationKey(req))];
    } },
    { method: 'GET', path: /^\/diagnosis\/debug-tasks$/, query: query => query.get('kind') === 'grayscale',
      async handle(context) { if (service.listGrayscaleTasks) return [200, { items: await service.listGrayscaleTasks(context) }]; } },
    { method: 'POST', path: /^\/diagnosis\/grayscale-tasks$/, async handle(context, _parts, req) {
      if (!service.createGrayscaleTask) return;
      const created = await service.createGrayscaleTask(context, parseGrayscaleDraft(await read(req)), operationKey(req));
      return [201, created];
    } },
    { method: 'GET', path: executionPath, async handle(context, [id]) {
      if (service.executionDetails) return [200, await service.executionDetails(context, id)];
    } },
    { method: 'POST', path: executionPath, async handle(context, [id], req) {
      const key = operationKey(req);
      if (service.execute) return [202, await service.execute(context, id, execCommand(await read(req)), key)];
    } },
    { method: 'PATCH', path: executionPath, async handle(context, [id], req) {
      const body = await read(req);
      const description = body.taskDescription === '' ? '' : workbenchOptionalText(body.taskDescription, 1000);
      if (service.updateExecution) return [200, await service.updateExecution(context, id, workbenchText(body.taskName, 120), description)];
    } },
  ];

  return async function workbenchController(req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)(\/.*)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, resource] = match;
    for (const route of routes) {
      if (req.method !== route.method || route.query && !route.query(url.searchParams)) continue;
      const parts = route.path.exec(resource);
      if (!parts) continue;
      const context = await authorize(req, projectId, requestId);
      const result = await route.handle(context, parts.slice(1).map(pathText), req, url.searchParams);
      if (!result) return false;
      json(res, ...result);
      return true;
    }
    return false;
  };
}

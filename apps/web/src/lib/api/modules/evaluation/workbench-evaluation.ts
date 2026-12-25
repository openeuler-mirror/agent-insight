import { createUiError } from '../../../../i18n/client-message';
import type { BenchmarkAgentOptions, BenchmarkRuntimeDefinition } from './benchmark';
import type { EvaluatorRef, ExperimentEvidence } from './evaluation';
import type { AgentEvaluationVersionRef } from './agent-evaluation-versions';
import { requestJson, requestResponse } from '../../shared/json-request';

export function isNativeWorkbenchExperiment(id: string) {
  return id.startsWith('wb-native-exp-');
}

export interface WorkbenchAsset {
  name: string;
  version: number;
}

export interface WorkbenchStaticEvaluation {
  skillName: string;
  version: number;
  contentHash?: string;
  gate: {
    state: 'not_started' | 'running' | 'failed' | 'stale' | 'blocked' | 'passed';
    highIssueCount: number;
    message: string;
  };
  evaluation: null | {
    id: string;
    status: string;
    ranAt: string;
    durationMs: number | null;
    errorMessage?: string;
    errorCode?: string;
    errorId?: string;
    scores: { scores?: Record<string, number>; comments?: Record<string, string>; maximum?: 5 | 100 };
    issues: {
      id: string;
      severity: string;
      summary: string;
      dimension: string;
      evidence?: string | null;
      reasoning?: string | null;
      suggestedFix?: string | null;
    }[];
  };
}

export type WorkbenchPreset = 'trigger' | 'use-case' | 'skill-ab';
export type WorkbenchDatasetRef = { id: string; revision: string; digest: string };
export type WorkbenchDataset = WorkbenchDatasetRef & {
  name: string;
  caseCount: number;
  eligiblePresets: WorkbenchPreset[];
};

export interface ExperimentFinding {
  traceIds?: string[];
  basis?: string;
  reviewedAt?: string;
  id: string;
  title: string;
  category: 'business' | 'process' | 'exception' | 'trigger';
  caseIds: string[];
  change: string;
}

export interface WorkbenchExperiment {
  review?: {
    failed: number;
    findings: ExperimentFinding[];
    agent?: string;
    model?: string;
    host?: string;
    evaluators: string[];
  };
  id: string;
  name: string;
  preset: WorkbenchPreset | 'retest';
  status: string;
  caseCount: number;
  createdAt: string;
  traceSource?: 'existing' | 'generate';
  grayscaleTaskId?: string;
}

export interface WorkbenchEvaluator extends EvaluatorRef {
  eligiblePresets: WorkbenchPreset[];
  executionDefaults?: EvaluatorAttemptOptions;
}

export interface WorkbenchExperimentCatalog {
  experiments: WorkbenchExperiment[];
  reusableDraft?: WorkbenchExperimentDraft;
  datasets: WorkbenchDataset[];
  versions: number[];
  evaluators: WorkbenchEvaluator[];
  evaluatorOptionsSupported?: boolean;
  executionTargets: {
    key: string;
    version: string;
    platform: string;
    hostname?: string;
    agent?: string;
    supportsSkillSnapshot: boolean;
    supportsTriggerRouting: boolean;
    models: string[];
    parameterDefinitions?: BenchmarkRuntimeDefinition[];
    maxConcurrency?: number;
    maxTimeoutSeconds?: number;
  }[];
}

type EvaluatorConfiguration = Record<string, Record<string, string | number | boolean>>;
interface EvaluatorAttemptOptions { attemptTimeoutSeconds: number; maxRetries: number }
type EvaluatorExecutionConfiguration = {
  overrides: Record<string, EvaluatorAttemptOptions>;
} & ({ mode: 'system' } | { mode: 'uniform'; uniform: EvaluatorAttemptOptions });

interface WorkbenchExperimentConfiguration {
  name?: string;
  preset: WorkbenchPreset;
  evaluators?: EvaluatorRef[];
  evaluatorConfigs?: EvaluatorConfiguration;
  evaluatorExecutionConfig?: EvaluatorExecutionConfiguration;
  compareVersion?: number;
  disableSkill?: boolean;
  versionAEnabled?: boolean;
  versionBEnabled?: boolean;
}

type ExecutionOptions = {
  executionTarget: string;
  model?: string;
  agentTimeoutSeconds?: number;
  executionConcurrency?: number;
  agentOptions?: BenchmarkAgentOptions;
};

export type WorkbenchTraceInput = { traceId: string; revision: string };

export type WorkbenchExperimentDraft = WorkbenchExperimentConfiguration & (
  | (ExecutionOptions & { traceSource: 'generate'; dataset: WorkbenchDatasetRef; caseIds: string[]; agentVersion?: AgentEvaluationVersionRef })
  | { traceSource: 'existing'; preset: 'use-case'; evidence: ExperimentEvidence[]; watchMode?: boolean; dataset?: WorkbenchDatasetRef; caseIds?: string[] }
  | (ExecutionOptions & { traceSource: 'existing'; preset: 'skill-ab'; traces: WorkbenchTraceInput[] })
);

export interface CreatedWorkbenchExperiment {
  experiment: WorkbenchExperiment;
  grayscaleTaskId?: string;
  selectedCaseIds: string[];
}

function responseError(): never {
  throw createUiError("web.errors.workbenchEvaluation.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

function staticEvaluationBody(value: unknown, asset: WorkbenchAsset): WorkbenchStaticEvaluation {
  const body = value as WorkbenchStaticEvaluation | undefined;
  if (body?.skillName !== asset.name || body.version !== asset.version || !body.gate?.state ||
      (body.evaluation !== null && (!body.evaluation?.id || !body.evaluation.scores || !Array.isArray(body.evaluation.issues)))) responseError();
  return body;
}

export function createWorkbenchEvaluationApi(transport: typeof fetch = fetch) {
  const skills = (projectId: string, name: string) =>
    `/v1/projects/${encodeURIComponent(projectId)}/evaluation/skill-workbench/skills/${encodeURIComponent(name)}`;
  const evaluations = (projectId: string, asset: WorkbenchAsset) =>
    `${skills(projectId, asset.name)}/versions/${asset.version}/evaluations`;
  async function post(path: string, input: object, key: string, signal?: AbortSignal): Promise<unknown> {
    const response = await requestResponse(transport, path, signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(input),
    });
    return response.json().catch(() => undefined);
  }
  return {
    async staticEvaluation(projectId: string, asset: WorkbenchAsset, signal?: AbortSignal) {
      return staticEvaluationBody(await requestJson(transport, evaluations(projectId, asset), signal), asset);
    },
    async experiments(projectId: string, asset: WorkbenchAsset, signal?: AbortSignal, reuseFromExperimentId?: string) {
      const query = new URLSearchParams({ version: String(asset.version) });
      if (reuseFromExperimentId) query.set('reuseFromExperimentId', reuseFromExperimentId);
      const body = await requestJson(transport, `${skills(projectId, asset.name)}/experiments?${query}`, signal) as
        WorkbenchExperimentCatalog | undefined;
      if (!Array.isArray(body?.experiments) || !Array.isArray(body.datasets) || !Array.isArray(body.versions) ||
          !Array.isArray(body.evaluators) || !Array.isArray(body.executionTargets) ||
          (reuseFromExperimentId && !body.reusableDraft)) responseError();
      return body;
    },
    async createExperiment(projectId: string, asset: WorkbenchAsset, input: WorkbenchExperimentDraft, key: string, signal?: AbortSignal) {
      const body = await post(skills(projectId, asset.name) + '/experiments', {
        ...input, version: asset.version,
      }, key, signal) as CreatedWorkbenchExperiment | undefined;
      if (typeof body?.experiment?.id !== 'string' || !body.experiment.id || !Array.isArray(body.selectedCaseIds) ||
          !body.selectedCaseIds.length || body.selectedCaseIds.some(id => typeof id !== 'string' || !id) ||
          (body.grayscaleTaskId !== undefined && (typeof body.grayscaleTaskId !== 'string' || !body.grayscaleTaskId)) ||
          (body.grayscaleTaskId === undefined && (input.traceSource === 'generate' || input.preset === 'skill-ab') &&
            body.experiment.preset !== input.preset)) responseError();
      return body;
    },
    async generateTriggerDataset(projectId: string, name: string, modelConfigId: string | undefined, key: string,
      signal?: AbortSignal, datasetName?: string, skillVersion?: number) {
      const body = await post(skills(projectId, name) + '/trigger-datasets', { modelConfigId, datasetName, skillVersion }, key, signal) as
        { dataset?: WorkbenchDataset } | undefined;
      const dataset = body?.dataset;
      if (!dataset?.id || !dataset.revision || !dataset.digest || !Array.isArray(dataset.eligiblePresets) ||
          !dataset.eligiblePresets.includes('trigger')) responseError();
      return dataset;
    },
  };
}

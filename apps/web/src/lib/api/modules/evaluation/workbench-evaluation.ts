import { createUiError } from '../../../../i18n/client-message';
import type { BenchmarkAgentOptions, BenchmarkRuntimeDefinition, BenchmarkSelection } from './benchmark';
import type { EvaluatorAttemptOptions, EvaluatorConfiguration, EvaluatorExecutionConfiguration } from './workbench-run-options';
import { createEvaluationClient, type EvaluatorRef, type ExperimentEvidence } from './evaluation';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { WorkbenchTask } from '../optimization/skill-workbench';

export function isNativeWorkbenchExperiment(id: string) {
  return id.startsWith('wb-native-exp-');
}

export interface WorkbenchAsset {
  name: string;
  version: number;
  sessionId?: string;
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

export interface WorkbenchStaticRun {
  kind: 'running' | 'done' | 'failed';
  overview?: WorkbenchStaticEvaluation;
  task?: WorkbenchTask | null;
  reused: boolean;
}

export type WorkbenchPreset = 'trigger' | 'use-case' | 'skill-ab';
export type WorkbenchDatasetRef = { id: string; revision: string; digest: string };
export type WorkbenchDataset = WorkbenchDatasetRef & {
  name: string;
  caseCount: number;
  datasetKind?: 'ideal_output' | 'benchmark';
  eligiblePresets: WorkbenchPreset[];
};

export interface WorkbenchExperiment {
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

interface WorkbenchExperimentConfiguration {
  name?: string;
  preset: WorkbenchPreset;
  evaluators?: EvaluatorRef[];
  evaluatorConfigs?: EvaluatorConfiguration;
  evaluatorExecutionConfig?: EvaluatorExecutionConfiguration;
  compareVersion?: number;
  versionAEnabled?: boolean;
  versionBEnabled?: boolean;
}

type AgentSkill = NonNullable<BenchmarkSelection['agentSkill']>;
export type WorkbenchSkillGroups = NonNullable<AgentSkill['groups']>;

export function workbenchSkillGroups(version: number, versions: number[], draft?: WorkbenchExperimentConfiguration,
  benchmark?: AgentSkill): WorkbenchSkillGroups {
  if (benchmark?.compare) return benchmark.groups ?? { control: null, skill: benchmark.version };
  const other = versions.find(candidate => candidate !== version);
  const control = draft?.versionAEnabled === false ? null : version;
  const skill = draft?.versionBEnabled === false ? null : draft?.compareVersion ?? other;
  return skill === undefined ? { control: null, skill: version } : { control, skill };
}

export function workbenchBenchmarkSkill(name: string, version: number, groups?: WorkbenchSkillGroups): AgentSkill {
  // Keep the original wire format for the historical no-Skill vs current version pairing.
  return { name, version, compare: !!groups,
    ...(groups && (groups.control !== null || groups.skill !== version) && { groups }) };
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
  | (ExecutionOptions & { traceSource: 'generate'; dataset: WorkbenchDatasetRef; caseIds: string[] })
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
      const query = asset.sessionId ? '?' + new URLSearchParams({ sessionId: asset.sessionId }) : '';
      return staticEvaluationBody(await requestJson(transport, evaluations(projectId, asset) + query, signal), asset);
    },
    async runStaticEvaluation(projectId: string, asset: WorkbenchAsset, force: boolean, key: string, signal?: AbortSignal) {
      const body = await post(evaluations(projectId, asset), {
        sessionId: asset.sessionId,
        formalAsset: !asset.sessionId,
        force,
      }, key, signal) as WorkbenchStaticRun | undefined;
      if (!body || !['running', 'done', 'failed'].includes(body.kind) || typeof body.reused !== 'boolean') responseError();
      if (body.overview) staticEvaluationBody(body.overview, asset);
      return body;
    },
    async reusableBenchmarkPlan(projectId: string, asset: WorkbenchAsset, item: WorkbenchExperiment, signal?: AbortSignal) {
      const { experiment } = await createEvaluationClient(transport).getExperimentReport(projectId, item.id, signal);
      const plan = experiment.plan;
      if (experiment.id !== item.id || plan.mode !== 'benchmark' || plan.agentSkill?.name !== asset.name ||
          plan.agentSkill.version !== asset.version || item.preset !== (plan.agentSkill.compare ? 'skill-ab' : 'use-case')) {
        throw createUiError('skillWorkbench.workbenchExperiments.configurationUnavailable');
      }
      return plan;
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
        ...input, sessionId: asset.sessionId, version: asset.version,
      }, key, signal) as CreatedWorkbenchExperiment | undefined;
      if (typeof body?.experiment?.id !== 'string' || !body.experiment.id || !Array.isArray(body.selectedCaseIds) ||
          !body.selectedCaseIds.length || body.selectedCaseIds.some(id => typeof id !== 'string' || !id) ||
          (body.grayscaleTaskId !== undefined && (typeof body.grayscaleTaskId !== 'string' || !body.grayscaleTaskId)) ||
          (body.grayscaleTaskId === undefined && (input.traceSource === 'generate' || input.preset === 'skill-ab') &&
            body.experiment.preset !== input.preset)) responseError();
      return body;
    },
    async generateTriggerDataset(projectId: string, name: string, modelConfigId: string | undefined, key: string, signal?: AbortSignal) {
      const body = await post(skills(projectId, name) + '/trigger-datasets', { modelConfigId }, key, signal) as
        { dataset?: WorkbenchDataset } | undefined;
      const dataset = body?.dataset;
      if (!dataset?.id || !dataset.revision || !dataset.digest || !Array.isArray(dataset.eligiblePresets) ||
          !dataset.eligiblePresets.includes('trigger')) responseError();
      return dataset;
    },
  };
}

import { createHash, randomUUID } from 'node:crypto';
import type { AgentRuntimeProvider } from '../../foundation/agent-runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { AppError, ErrorReporter } from '../../foundation/common/errors/app-error';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { DatasetService } from '../dataset-service';
import type { EvaluatorRegistry, EvaluationValue, EvaluatorResult } from '../evaluation-service';
import type { CaseTraceSelection, ExperimentCase, ExperimentDraft, ExperimentService, FrozenExperimentPlan } from '../experiment-service';
import type { ExperimentRecords } from './experiment-records';

const caseLimit = 100;
const evaluatorLimit = 3;
const traceIdPattern = /^[0-9a-f]{32}$/;
const revisionPattern = /^[0-9a-f]{64}$/;
const datasetRevision = /^[1-9][0-9]{0,18}$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const evaluatorPart = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

export function experimentError(code: string, category: ErrorCategory, safeMessage: string, retryable = false, cause?: unknown): AppError {
  return new ApplicationError({ code, category, safeMessage, retryable }, { cause });
}

const invalid = () => experimentError('EXPERIMENT_INVALID_PLAN', 'invalid-input', '请检查实验名称、数据版本、评估器和用例映射。');
const missing = () => experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function match(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalid();
  return value;
}

export function parseExperimentDraft(value: unknown): ExperimentDraft {
  const body = object(value);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100 || name.includes('\0')) throw invalid();
  const plan = object(body.plan);
  const dataset = object(plan.dataset);
  const assets = {
    dataset: {
      id: match(dataset.id, idPattern), revision: match(dataset.revision, datasetRevision), digest: match(dataset.digest, digestPattern),
    },
    evaluators: [] as { key: string; version: string }[],
  };
  if (!Array.isArray(plan.evaluators) || !plan.evaluators.length || plan.evaluators.length > evaluatorLimit) throw invalid();
  const selected = new Set<string>();
  for (const item of plan.evaluators) {
    const evaluator = object(item);
    const key = match(evaluator.key, evaluatorPart);
    const version = match(evaluator.version, evaluatorPart);
    const id = `${key}@${version}`;
    if (selected.has(id)) throw invalid();
    selected.add(id);
    assets.evaluators.push({ key, version });
  }
  if (plan.mode === 'execute_then_score') {
    return { name, plan: { ...assets, mode: plan.mode, executionTarget: match(plan.executionTarget, evaluatorPart) } };
  }
  if (plan.mode !== 'score_only' || !Array.isArray(plan.evidence) || !plan.evidence.length || plan.evidence.length > caseLimit) throw invalid();
  const caseIds = new Set<string>();
  const evidence: CaseTraceSelection[] = plan.evidence.map(item => {
    const selection = object(item);
    const caseId = match(selection.caseId, /^[^\u0000-\u001f]{1,128}$/);
    if (caseIds.has(caseId)) throw invalid();
    caseIds.add(caseId);
    return {
      caseId, traceId: match(selection.traceId, traceIdPattern), revision: match(selection.revision, revisionPattern),
      spanId: match(selection.spanId, /^[0-9a-f]{16}$/),
    };
  });
  return { name, plan: { ...assets, mode: plan.mode, evidence } };
}

export interface ExperimentEvidence {
  readOutputs(context: WorkspaceContext, trace: Pick<CaseTraceSelection, 'traceId' | 'revision'>, key: string):
    Promise<{ artifact: ArtifactRef; outputs: ReadonlyMap<string, EvaluationValue> }>;
}

interface Dependencies {
  records: ExperimentRecords;
  datasets: DatasetService;
  evaluators: EvaluatorRegistry;
  evidence: ExperimentEvidence;
  runtime?: AgentRuntimeProvider;
  reporter: ErrorReporter;
  instanceId: string;
  leaseMs: number;
}

function checkKey(key: string) {
  if (!/^[!-~]{1,256}$/.test(key)) throw experimentError('EXPERIMENT_INVALID_KEY', 'invalid-input', '请提供有效的 Idempotency-Key。');
}

const noTrajectory = {
  async read(): Promise<never> {
    throw experimentError('EXPERIMENT_UNSUPPORTED_EVIDENCE', 'unsupported-operation', '此运行仅支持结果类评估器。');
  },
};

export function createExperimentService({ records, datasets, evaluators, evidence, runtime, reporter, instanceId, leaseMs }: Dependencies):
  ExperimentService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  function getEvaluators(plan: FrozenExperimentPlan | ExperimentDraft['plan']) {
    return plan.evaluators.map(ref => {
      const evaluator = evaluators.get(ref);
      if (!evaluator || evaluator.required.includes('trajectory')) {
        throw experimentError('EXPERIMENT_EVALUATOR_UNAVAILABLE', 'invalid-input', '指定的结果评估器版本未注册。');
      }
      return evaluator;
    });
  }

  function getRuntime(target: string, version?: string) {
    if (!runtime || runtime.key !== target || (version !== undefined && runtime.version !== version)) {
      throw experimentError('EXPERIMENT_RUNTIME_UNAVAILABLE', 'unavailable', '该实验执行端或版本当前未配置。');
    }
    return runtime;
  }

  async function freeze(context: WorkspaceContext, draft: ExperimentDraft, key: string): Promise<FrozenExperimentPlan> {
    const { plan } = draft;
    const dataset = await datasets.get(context, plan.dataset.id, plan.dataset.revision);
    if (dataset.digest !== plan.dataset.digest) {
      throw experimentError('EXPERIMENT_DATASET_CHANGED', 'conflict', '评测集摘要与指定版本不一致。');
    }
    getEvaluators(plan);
    if (plan.mode === 'execute_then_score') {
      const provider = getRuntime(plan.executionTarget);
      if (!dataset.cases.length || dataset.cases.length > caseLimit) throw invalid();
      return {
        ...plan, runtimeVersion: provider.version,
        cases: dataset.cases.map(item => ({ id: item.id, input: item.input, reference: item.expectedOutput })),
      };
    }
    const byCaseId = new Map(dataset.cases.map(item => [item.id, item]));
    const groups = new Map<string, CaseTraceSelection[]>();
    for (const selection of plan.evidence) {
      if (!byCaseId.has(selection.caseId)) throw invalid();
      const snapshotKey = 'experiment:' + hash(JSON.stringify([key, selection.traceId, selection.revision]));
      const group = groups.get(snapshotKey);
      if (group) group.push(selection);
      else groups.set(snapshotKey, [selection]);
    }
    const pinnedCases = new Map<string, ExperimentCase>();
    let storedBytes = 0;
    for (const [snapshotKey, selections] of groups) {
      const snapshot = await evidence.readOutputs(context, selections[0], snapshotKey);
      for (const { caseId, spanId } of selections) {
        const item = byCaseId.get(caseId)!;
        const output = snapshot.outputs.get(spanId);
        if (output === undefined || output === null) {
          throw experimentError('EXPERIMENT_TRACE_OUTPUT_MISSING', 'invalid-input', '所选 Span 没有可评分的输出。');
        }
        const pinned = { id: item.id, input: item.input, reference: item.expectedOutput, output, artifact: snapshot.artifact };
        storedBytes += Buffer.byteLength(JSON.stringify(pinned));
        if (storedBytes > 4 * 1024 ** 2) {
          throw experimentError('EXPERIMENT_PLAN_TOO_LARGE', 'payload-too-large', '固定后的实验数据超过大小限制。');
        }
        pinnedCases.set(caseId, pinned);
      }
    }
    return { ...plan, cases: plan.evidence.map(({ caseId }) => pinnedCases.get(caseId)!) };
  }

  async function run(context: WorkspaceContext, plan: FrozenExperimentPlan): Promise<EvaluatorResult[]> {
    const scorers = getEvaluators(plan);
    const provider = plan.mode === 'execute_then_score' ? getRuntime(plan.executionTarget, plan.runtimeVersion) : undefined;
    const results: EvaluatorResult[] = [];
    for (const item of plan.cases) {
      context.signal?.throwIfAborted();
      let output: EvaluationValue | undefined = item.output;
      if (provider) output = (await provider.run(context, { agentKey: provider.key, prompt: item.input, timeoutMs: 120_000 })).text;
      for (const evaluator of scorers) {
        context.signal?.throwIfAborted();
        results.push(await evaluator.evaluate(context, { caseId: item.id, output, reference: item.reference }, noTrajectory));
      }
    }
    return results;
  }

  return {
    list: context => records.list(context),
    async create(context, input, key) {
      checkKey(key);
      const draft = parseExperimentDraft(input);
      const requestDigest = hash(JSON.stringify(draft));
      const prior = await records.findCreate(context, key);
      if (prior) {
        if (prior.requestDigest !== requestDigest) {
          throw experimentError('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于另一个实验请求。');
        }
        return prior.experiment;
      }
      const plan = await freeze(context, draft, key);
      if (Buffer.byteLength(JSON.stringify(plan)) > 4 * 1024 ** 2) {
        throw experimentError('EXPERIMENT_PLAN_TOO_LARGE', 'payload-too-large', '固定后的实验数据超过大小限制。');
      }
      return records.create(context, { id: randomUUID(), name: draft.name, createdAt: new Date().toISOString(),
        plan, requestDigest, key });
    },
    async start(context, id, key) {
      checkKey(key);
      if (!idPattern.test(id)) throw missing();
      return records.start(context, id, { runId: randomUUID(), key });
    },
    async report(context, id) {
      const report = idPattern.test(id) ? await records.report(context, id) : undefined;
      if (!report) throw missing();
      return report;
    },
    async cancel(context, id) {
      const report = idPattern.test(id) ? await records.cancel(context, id) : undefined;
      if (!report) throw missing();
      return report;
    },
    listExecutionTargets() {
      return runtime ? [{ key: runtime.key, version: runtime.version }] : [];
    },
    async workOnce(context) {
      const lease = randomUUID();
      const claimed = await records.claim(context, lease, leaseMs, runtime);
      if (!claimed) return false;
      const { jobId, plan } = claimed;
      const controller = new AbortController();
      const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
      let renewing: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (renewing || signal.aborted) return;
        renewing = records.renew(context, jobId, lease, leaseMs).then(active => {
          if (!active) controller.abort();
        }).catch(() => controller.abort()).finally(() => { renewing = undefined; });
      }, Math.max(1, Math.floor(leaseMs / 3)));
      let outcome: { results: EvaluatorResult[]; errorId?: string; errorCode?: string };
      try {
        outcome = { results: await run({ ...context, signal }, plan) };
      } catch (error) {
        if (signal.aborted) return true;
        const { response } = reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId, jobId });
        outcome = { results: [], errorId: response.error_id, errorCode: response.code };
      } finally {
        clearInterval(timer);
        await renewing;
      }
      if (!signal.aborted) await records.finish(context, jobId, lease, outcome);
      return true;
    },
  };
}

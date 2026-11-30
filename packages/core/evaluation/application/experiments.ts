import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { DatasetService } from '../dataset-service';
import type { Evaluator, EvaluatorRef, EvaluatorRegistry, EvaluationValue } from '../evaluation-service';
import type { CaseResult, CaseTraceSelection, ExperimentCase, ExperimentDeviceSelection, ExperimentDraft, ExperimentExecutor, ExperimentService, FrozenExperimentPlan } from '../experiment-service';
import type { ExperimentRecords } from './experiment-records';
import { experimentError, experimentName, invalidExperimentPlan, isOrdinaryExperimentId, maxExperimentCases, parseExperimentDraft } from '../experiment-input';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const missing = () => experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');

export interface ExperimentEvidence {
  readOutputs(context: WorkspaceContext, trace: Pick<CaseTraceSelection, 'traceId' | 'revision'>, key: string):
    Promise<{ artifact: ArtifactRef; outputs: ReadonlyMap<string, EvaluationValue> }>;
}

interface Dependencies {
  records: ExperimentRecords;
  datasets: DatasetService;
  evaluators: EvaluatorRegistry;
  evidence: ExperimentEvidence;
  runtimes: readonly ExperimentExecutor[];
  listDeviceExecutionTargets?: ExperimentService['listDeviceExecutionTargets'];
  reporter: ErrorReporter;
  instanceId: string;
  leaseMs: number;
}

function defaultExperimentName(now: Date) {
  const pad = (part: number) => String(part).padStart(2, '0');
  return `Agent 评测 ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function checkKey(key: string) {
  if (!/^[!-~]{1,256}$/.test(key)) throw experimentError('EXPERIMENT_INVALID_KEY', 'invalid-input', '请提供有效的 Idempotency-Key。');
}

const noTrajectory = {
  async read(): Promise<never> {
    throw experimentError('EXPERIMENT_UNSUPPORTED_EVIDENCE', 'unsupported-operation', '此运行仅支持结果类评估器。');
  },
};

export function getExperimentEvaluators(evaluators: EvaluatorRegistry, refs: readonly EvaluatorRef[]) {
  return refs.map(ref => {
    const evaluator = evaluators.get(ref);
    if (!evaluator || evaluator.required.includes('trajectory')) {
      throw experimentError('EXPERIMENT_EVALUATOR_UNAVAILABLE', 'invalid-input', '指定的结果评估器版本未注册。');
    }
    return evaluator;
  });
}

export async function evaluateExperimentCase(context: WorkspaceContext, runId: string, item: ExperimentCase,
  scorers: readonly Evaluator[], runtime?: ExperimentExecutor, deviceSelection?: ExperimentDeviceSelection): Promise<CaseResult[]> {
  context.signal?.throwIfAborted();
  let output: EvaluationValue | undefined = item.output;
  let traceId = item.traceId;
  if (runtime) {
    const executed = await runtime.executeCase(context, { runId, caseId: item.id, prompt: item.input, timeoutMs: 120_000, deviceSelection });
    output = executed.text;
    traceId = executed.traceId;
  }
  const results: CaseResult[] = [];
  for (const evaluator of scorers) {
    context.signal?.throwIfAborted();
    const result = await evaluator.evaluate(context, { caseId: item.id, output, reference: item.reference }, noTrajectory);
    results.push({ ...result, traceId });
  }
  return results;
}

export function createExperimentService({
  records, datasets, evaluators, evidence, runtimes, listDeviceExecutionTargets = async () => ({ agents: [] }),
  reporter, instanceId, leaseMs,
}: Dependencies):
  ExperimentService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  function getRuntime(target: string, version?: string) {
    const runtime = runtimes.find(candidate => candidate.key === target && (version === undefined || version === candidate.version));
    if (!runtime) {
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
    getExperimentEvaluators(evaluators, plan.evaluators);
    if (plan.mode !== 'score_only') {
      const provider = getRuntime(plan.executionTarget);
      if (plan.mode === 'device_execute_then_score') {
        const { clientId, platform, agent, model } = plan.deviceSelection;
        const { agents } = await listDeviceExecutionTargets(context);
        const target = agents.flatMap(entry => entry.targets).find(item => item.targetKey === plan.executionTarget &&
          item.clientId === clientId && item.platform === platform && item.agent === agent);
        if (!target?.supportsGenericTrace || (dataset.datasetKind === 'reliability' && !target.supportsFaultInjection) ||
            (model && !target.models.some(item => item.id === model))) {
          throw experimentError('EXPERIMENT_DEVICE_TARGET_UNAVAILABLE', 'invalid-input', '所选设备、Agent 或模型当前不可用于实验执行。');
        }
      } else if (provider.requiresDeviceSelection) {
        throw invalidExperimentPlan();
      }
      if (!dataset.cases.length || dataset.cases.length > maxExperimentCases) throw invalidExperimentPlan();
      return {
        ...plan, runtimeVersion: provider.version,
        cases: dataset.cases.map(item => ({ id: item.id, input: item.input, reference: item.expectedOutput })),
      };
    }
    const byCaseId = new Map(dataset.cases.map(item => [item.id, item]));
    const groups = new Map<string, CaseTraceSelection[]>();
    for (const selection of plan.evidence) {
      if (!byCaseId.has(selection.caseId)) throw invalidExperimentPlan();
      const snapshotKey = 'experiment:' + hash(JSON.stringify([key, selection.traceId, selection.revision]));
      const group = groups.get(snapshotKey);
      if (group) group.push(selection);
      else groups.set(snapshotKey, [selection]);
    }
    const pinnedCases = new Map<string, ExperimentCase>();
    let storedBytes = 0;
    for (const [snapshotKey, selections] of groups) {
      const snapshot = await evidence.readOutputs(context, selections[0], snapshotKey);
      for (const { caseId, spanId, traceId } of selections) {
        const item = byCaseId.get(caseId)!;
        const output = snapshot.outputs.get(spanId);
        if (output === undefined || output === null) {
          throw experimentError('EXPERIMENT_TRACE_OUTPUT_MISSING', 'invalid-input', '所选 Span 没有可评分的输出。');
        }
        const pinned = { id: item.id, input: item.input, reference: item.expectedOutput, output, artifact: snapshot.artifact, traceId };
        storedBytes += Buffer.byteLength(JSON.stringify(pinned));
        if (storedBytes > 4 * 1024 ** 2) {
          throw experimentError('EXPERIMENT_PLAN_TOO_LARGE', 'payload-too-large', '固定后的实验数据超过大小限制。');
        }
        pinnedCases.set(caseId, pinned);
      }
    }
    return { ...plan, cases: plan.evidence.map(({ caseId }) => pinnedCases.get(caseId)!) };
  }

  async function run(context: WorkspaceContext, runId: string, plan: FrozenExperimentPlan): Promise<CaseResult[]> {
    const scorers = getExperimentEvaluators(evaluators, plan.evaluators);
    const provider = plan.mode !== 'score_only' ? getRuntime(plan.executionTarget, plan.runtimeVersion) : undefined;
    const selection = plan.mode === 'device_execute_then_score' ? plan.deviceSelection : undefined;
    const results: CaseResult[] = [];
    for (const item of plan.cases) {
      results.push(...await evaluateExperimentCase(context, runId, item, scorers, provider, selection));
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
      if (!isOrdinaryExperimentId(id)) throw missing();
      return records.start(context, id, { runId: randomUUID(), key });
    },
    async copyAndStart(context, id, key) {
      checkKey(key);
      if (key.length > 128) throw experimentError('EXPERIMENT_INVALID_KEY', 'invalid-input', '请提供有效的 Idempotency-Key。');
      if (!isOrdinaryExperimentId(id)) throw missing();
      const now = new Date();
      return records.copyAndStart(context, id, {
        copyId: randomUUID(), name: defaultExperimentName(now), createdAt: now.toISOString(),
        runId: randomUUID(), key, requestDigest: hash(JSON.stringify(['copy', id])),
      });
    },
    async report(context, id) {
      const report = isOrdinaryExperimentId(id) ? await records.report(context, id) : undefined;
      if (!report) throw missing();
      return report;
    },
    async rename(context, id, name) {
      const renamed = isOrdinaryExperimentId(id) ? await records.rename(context, id, experimentName(name)) : undefined;
      if (!renamed) throw missing();
      return renamed;
    },
    async cancel(context, id) {
      const report = isOrdinaryExperimentId(id) ? await records.cancel(context, id) : undefined;
      if (!report) throw missing();
      return report;
    },
    listExecutionTargets() {
      return runtimes.filter(runtime => !runtime.requiresDeviceSelection).map(({ key, version }) => ({ key, version }));
    },
    listDeviceExecutionTargets,
    async workOnce(context) {
      const lease = randomUUID();
      const claimed = await records.claim(context, lease, leaseMs, runtimes);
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
      let outcome: { results: CaseResult[]; errorId?: string; errorCode?: string };
      try {
        outcome = { results: await run({ ...context, signal }, jobId, plan) };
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

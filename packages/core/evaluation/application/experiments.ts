import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DatasetVersion } from '../interfaces/dataset-service';
import type { Evaluator, EvaluatorInput, EvaluatorRef, EvaluatorRegistry, EvaluatorRunSettings, EvaluationEvidenceReader, EvaluationValue } from '../interfaces/evaluation-service';
import type {
  CaseResult, ExperimentCase, ExperimentDeviceSelection, ExperimentDraft, ExperimentExecutor,
  ExperimentService, FrozenExperimentPlan, ScoreExperimentCase,
} from '../interfaces/experiment-service';
import type { ClaimedExperiment } from '../interfaces/internal/experiment-records';
import { experimentError, experimentName, invalidExperimentPlan, isOrdinaryExperimentId, maxExperimentCases, parseExperimentDraft } from '../validation/experiment-input';
import { readExperimentCaseContext, readExperimentCaseInputs } from './experiment-case-context';
import { findModelComparison } from './experiment-model-comparison';
import { validateExperimentWatchEvaluators } from './experiment-watch';
import type { ExperimentTrajectoryReader, ExperimentServiceDependencies } from '../interfaces/internal/experiments';
import type { CustomExperimentEvaluators } from '../interfaces/internal/trajectory-custom-evaluators';
import { pinnedCustomEvaluator } from './experiment-custom-evaluators';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const missing = () => experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');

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

export function getExperimentEvaluators(evaluators: EvaluatorRegistry, refs: readonly EvaluatorRef[], allowTrajectory = false,
  snapshots?: FrozenExperimentPlan['customEvaluatorSnapshots'], custom?: CustomExperimentEvaluators) {
  return refs.map(ref => {
    const pinned = snapshots?.find(item => item.id === ref.key && item.version === ref.version);
    const evaluator = pinned && custom ? pinnedCustomEvaluator(pinned, custom) : evaluators.get(ref);
    if (!evaluator || (!allowTrajectory && evaluator.required.includes('trajectory'))) {
      throw experimentError('EXPERIMENT_EVALUATOR_UNAVAILABLE', 'invalid-input', '指定的评估器版本未注册或不适用于此运行。');
    }
    return evaluator;
  });
}

export function canScoreWithoutTraceOutput(scorers: readonly Evaluator[]) {
  return scorers.length > 0 && scorers.every(scorer => scorer.required.includes('trajectory') && !scorer.required.includes('output'));
}

async function evaluateWithSettings(context: WorkspaceContext, evaluator: Evaluator, input: EvaluatorInput,
  reader: EvaluationEvidenceReader, settings?: EvaluatorRunSettings) {
  if (!settings) return evaluator.evaluate(context, input, reader);
  const maxRetries = settings.maxRetries ?? 0;
  for (let attempt = 0; ; attempt++) {
    context.signal?.throwIfAborted();
    const timeout = AbortSignal.timeout((settings.timeoutSeconds ?? 120) * 1_000);
    const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
    let rejectAbort: (reason: unknown) => void;
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    const onAbort = () => rejectAbort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await Promise.race([aborted,
        evaluator.evaluate({ ...context, signal }, { ...input, matching: settings.matching }, reader)]);
      signal.throwIfAborted();
      return { ...result, evidence: { ...result.evidence, attempts: attempt + 1 } };
    } catch (error) {
      context.signal?.throwIfAborted();
      if (attempt >= maxRetries || !(timeout.aborted || error instanceof ApplicationError && error.definition.retryable)) {
        return { caseId: input.caseId, evaluator: { key: evaluator.key, version: evaluator.version }, status: 'unscored' as const,
          reason: timeout.aborted ? 'EXPERIMENT_EVALUATOR_TIMEOUT'
            : error instanceof ApplicationError ? error.definition.code : 'EXPERIMENT_EVALUATOR_FAILED',
          evidence: { attempts: attempt + 1, ...(evaluator.source === 'custom' && { evaluatorName: evaluator.name }) } };
      }
      await delay(250 * 2 ** attempt, undefined, { signal: context.signal });
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export async function evaluateExperimentCase(context: WorkspaceContext, runId: string, item: ExperimentCase,
  scorers: readonly Evaluator[], runtime?: ExperimentExecutor, deviceSelection?: ExperimentDeviceSelection,
  readTrajectory?: ExperimentTrajectoryReader, evidenceOwner?: string, settings?: readonly EvaluatorRunSettings[]): Promise<CaseResult[]> {
  context.signal?.throwIfAborted();
  let output: EvaluationValue | undefined = item.output;
  let traceId = item.traceId;
  if (runtime) {
    const executed = await runtime.executeCase(context, { runId, caseId: item.id, prompt: item.input, timeoutMs: 120_000, deviceSelection });
    output = executed.text;
    traceId = executed.traceId;
  }
  const scoringContext = evidenceOwner ? { ...context, principalId: evidenceOwner } : context;
  const needsTrajectory = scorers.some(evaluator => evaluator.required.includes('trajectory'));
  const frozen = traceId && readTrajectory && (item.artifact || needsTrajectory) ? await readTrajectory(
    scoringContext, traceId, runtime ? undefined : item.artifact, 'experiment-result:' + hash(JSON.stringify([runId, item.id, traceId])),
  ) : undefined;
  const results: CaseResult[] = [];
  for (const evaluator of scorers) {
    context.signal?.throwIfAborted();
    if (evaluator.required.includes('trajectory') && !frozen) {
      results.push({ caseId: item.id, evaluator: { key: evaluator.key, version: evaluator.version }, status: 'unscored',
        reason: '没有可读取的 Trace 证据。', traceId });
      continue;
    }
    const { caseContext, conversation, skillTrigger, faultInjectionType } = item;
    const configured = settings?.find(setting => setting.key === evaluator.key && setting.version === evaluator.version)
      ?? (evaluator.source === 'custom' ? { key: evaluator.key, version: evaluator.version } : undefined);
    const result = await evaluateWithSettings(scoringContext, evaluator, { caseId: item.id, taskInput: item.input, datasetInput: item.datasetInput,
      output, reference: item.reference, caseContext, conversation, skillTrigger, faultInjectionType, trajectory: frozen?.trajectory },
    frozen?.reader ?? noTrajectory, configured);
    results.push({ ...result, traceId });
  }
  return results;
}

export function createExperimentService({
  records, datasets, evaluators, customEvaluators, evidence, runtimes, agentVersions, comparisonTraces, listDeviceExecutionTargets = async () => ({ agents: [] }),
  scoreWatchCase, reporter, instanceId, leaseMs,
}: ExperimentServiceDependencies):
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
    const dataset = plan.dataset && await datasets.get(context, plan.dataset.id, plan.dataset.revision);
    if (plan.dataset && dataset?.digest !== plan.dataset.digest) {
      throw experimentError('EXPERIMENT_DATASET_CHANGED', 'conflict', '评测集摘要与指定版本不一致。');
    }
    let allowMissingOutput = false;
    const customEvaluatorSnapshots = [];
    if (plan.mode === 'score_only' && plan.watch) validateExperimentWatchEvaluators(plan.evaluators);
    else {
      if (plan.evaluators.some(ref => ref.key === 'preset-agent-task-completion') &&
          plan.evaluators.some(ref => ref.key === 'preset-task-completion-no-ref')) {
        throw experimentError('EXPERIMENT_EVALUATORS_CONFLICT', 'invalid-input', '请选择一种任务完成度评估器。');
      }
      for (const ref of plan.evaluators) {
        if (evaluators.get(ref) || !customEvaluators) continue;
        try {
          customEvaluatorSnapshots.push(await customEvaluators.resolve(context, ref.key, ref.version));
        } catch (error) {
          if (!(error instanceof ApplicationError) || error.definition.code !== 'TRAJECTORY_EVALUATOR_UNAVAILABLE') throw error;
        }
      }
      const scorers = getExperimentEvaluators(evaluators, plan.evaluators, plan.mode !== 'execute_then_score' && Boolean(evidence.readTrajectory),
        customEvaluatorSnapshots, customEvaluators);
      allowMissingOutput = plan.mode === 'score_only' && !plan.comparison && canScoreWithoutTraceOutput(scorers);
    }
    const pinned = customEvaluatorSnapshots.length ? { customEvaluatorSnapshots } : {};
    if (plan.mode !== 'score_only') {
      if (!dataset) throw invalidExperimentPlan();
      const selected = plan.caseIds && new Set(plan.caseIds);
      const cases = selected ? dataset.cases.filter(item => selected.has(item.id)) : dataset.cases;
      if (!cases.length || cases.length > maxExperimentCases || (selected && selected.size !== cases.length) ||
          cases.some(item => !item.input.trim())) throw invalidExperimentPlan();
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
        if (plan.agentVersion) {
          const { id, revision, digest } = plan.agentVersion;
          const history = await agentVersions?.listVersions(context, { platform, agentName: agent });
          if (!history?.versions.some(item => item.id === id && item.revision === revision && item.digest === digest)) {
            throw experimentError('EXPERIMENT_AGENT_VERSION_UNAVAILABLE', 'invalid-input', 'The selected evaluation version is unavailable for this Agent.');
          }
        }
      } else if (provider.requiresDeviceSelection) {
        throw invalidExperimentPlan();
      }
      return {
        ...plan, ...pinned, runtimeVersion: provider.version,
        cases: cases.map(item => ({
          id: item.id, input: item.input, datasetInput: item.input, reference: item.expectedOutput, ...readExperimentCaseInputs(item, dataset.targetSkill),
        })),
      };
    }
    if (plan.comparison && !comparisonTraces) {
      throw experimentError('EXPERIMENT_COMPARISON_UNAVAILABLE', 'unavailable', '当前部署无法配对模型 Trace。');
    }
    const pairing = plan.comparison && comparisonTraces ? await findModelComparison(context, plan.comparison, comparisonTraces) : undefined;
    const selections = pairing?.evidence ?? plan.evidence;
    const byCaseId = new Map(dataset?.cases.map(item => [item.id, item]));
    const byInput = new Map(dataset?.cases.map(item => [item.input.trim(), item]));
    const byPairId = new Map(pairing?.pairs.map(pair => [pair.id, pair.input]));
    const groups = new Map<string, ScoreExperimentCase[]>();
    for (const selection of selections) {
      if (dataset && !pairing && !byCaseId.has(selection.caseId)) throw invalidExperimentPlan();
      const snapshotKey = 'experiment:' + hash(JSON.stringify([key, selection.traceId, selection.revision]));
      const group = groups.get(snapshotKey);
      if (group) group.push(selection);
      else groups.set(snapshotKey, [selection]);
    }
    const pinnedCases = new Map<string, ExperimentCase>();
    const sourceVersions = new Map<string, DatasetVersion>();
    if (dataset) sourceVersions.set(dataset.id + '@' + dataset.revision, dataset);
    let storedBytes = 0;
    for (const [snapshotKey, selections] of groups) {
      const snapshot = await evidence.readOutputs(context, selections[0], snapshotKey);
      for (const { caseId, spanId, traceId, referenceOutput, contextSource, comparisonCaseId } of selections) {
        const item = comparisonCaseId ? byInput.get(byPairId.get(comparisonCaseId) ?? '') : byCaseId.get(caseId);
        const output = snapshot.outputs.get(spanId);
        if (output == null && (!allowMissingOutput || !snapshot.outputs.has(spanId))) {
          throw experimentError('EXPERIMENT_TRACE_OUTPUT_MISSING', 'invalid-input', '所选 Span 没有可评分的输出。');
        }
        const { caseContext: frozenContext, ...caseInputs } = readExperimentCaseInputs(item, dataset?.targetSkill);
        let caseContext = frozenContext;
        if (contextSource) {
          const { id, revision, digest } = contextSource.dataset;
          const sourceKey = id + '@' + revision;
          const source = sourceVersions.get(sourceKey) ?? await datasets.get(context, id, revision);
          sourceVersions.set(sourceKey, source);
          const sourceCase = source.cases.find(caseData => caseData.id === contextSource.caseId);
          caseContext = sourceCase && readExperimentCaseContext(sourceCase.values);
          if (digest !== source.digest || !caseContext) {
            throw experimentError('EXPERIMENT_CONTEXT_SOURCE_CHANGED', 'conflict', '工具与 Skill 目录与指定的评测集版本不一致。');
          }
        }
        const pinned = { id: caseId, input: item?.input ?? (snapshot.inputForSpan ? snapshot.inputForSpan(spanId) : snapshot.input) ?? '', datasetInput: item?.input, reference: referenceOutput ?? item?.expectedOutput ?? '', output: output ?? null,
          artifact: snapshot.artifact, traceId, ...caseInputs, ...(caseContext && { caseContext }) };
        storedBytes += Buffer.byteLength(JSON.stringify(pinned));
        if (storedBytes > 4 * 1024 ** 2) {
          throw experimentError('EXPERIMENT_PLAN_TOO_LARGE', 'payload-too-large', '固定后的实验数据超过大小限制。');
        }
        pinnedCases.set(caseId, pinned);
      }
    }
    return {
      ...plan, ...pinned, evidence: selections, ...(pairing && { comparisonPairs: pairing.pairs }),
      cases: selections.map(({ caseId }) => pinnedCases.get(caseId)!),
    };
  }

  async function run(context: WorkspaceContext, { jobId, plan, completedCases, ownerId }: ClaimedExperiment, leaseToken: string) {
    const watch = plan.mode === 'score_only' && plan.watch;
    if (watch && !scoreWatchCase) {
      throw experimentError('EXPERIMENT_WATCH_UNAVAILABLE', 'unavailable', '持续评估当前不可用。');
    }
    const scorers = watch ? [] : getExperimentEvaluators(evaluators, plan.evaluators, Boolean(evidence.readTrajectory),
      plan.customEvaluatorSnapshots, customEvaluators);
    const provider = plan.mode !== 'score_only' ? getRuntime(plan.executionTarget, plan.runtimeVersion) : undefined;
    const selection = plan.mode === 'device_execute_then_score' ? plan.deviceSelection : undefined;
    for (let index = completedCases; index < plan.cases.length; index++) {
      const item = plan.cases[index];
      const results = watch && scoreWatchCase ? await scoreWatchCase({ ...context, principalId: ownerId }, plan.evaluators, item) :
        await evaluateExperimentCase(context, jobId, item, scorers, provider, selection, evidence.readTrajectory, ownerId, plan.evaluatorSettings);
      context.signal?.throwIfAborted();
      if (!await records.checkpointCase(context, jobId, leaseToken, index, results)) return false;
    }
    return true;
  }

  return {
    list: (context, ids) => records.list(context, ids),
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
    async report(context, id, options) {
      const report = isOrdinaryExperimentId(id) ? await records.report(context, id, options?.includeBaseline) : undefined;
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
      const { jobId } = claimed;
      const controller = new AbortController();
      const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
      let renewing: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (renewing || signal.aborted) return;
        renewing = records.renew(context, jobId, lease, leaseMs).then(active => {
          if (!active) controller.abort();
        }).catch(() => controller.abort()).finally(() => { renewing = undefined; });
      }, Math.max(1, Math.floor(leaseMs / 3)));
      let outcome: { errorId?: string; errorCode?: string } = {};
      try {
        if (!await run({ ...context, signal }, claimed, lease)) return true;
      } catch (error) {
        if (signal.aborted) return true;
        const { response } = reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId, jobId });
        outcome = { errorId: response.error_id, errorCode: response.code };
      } finally {
        clearInterval(timer);
        await renewing;
      }
      if (!signal.aborted) await records.finish(context, jobId, lease, outcome);
      return true;
    },
  };
}

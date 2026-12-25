import { availableTeams, matchesTeamAsset, type TeamExecution } from '../../foundation/device-protocol/evaluation-execution';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { isEnterpriseEvaluationAgent } from '../../foundation/device-protocol/evaluation-execution';
import type { DatasetVersion } from '../interfaces/dataset-service';
import type { Evaluator, EvaluatorInput, EvaluatorRef, EvaluatorRegistry, EvaluatorRunSettings, EvaluationEvidenceReader, EvaluationValue } from '../interfaces/evaluation-service';
import { legacyExecutionTimeoutSeconds, ordinaryExecutionLimits } from '../interfaces/experiment-service';
import type {
  CaseResult, Experiment, ExperimentCase, ExperimentDeviceSelection, ExperimentDeviceTarget, ExperimentDraft, ExperimentExecutor,
  ExperimentPlan, ExperimentService, FrozenExperimentPlan, OrdinaryCaseExecution, ScoreExperimentCase,
} from '../interfaces/experiment-service';
import { experimentAgentName, experimentHarness, type ExperimentTraceAgent } from '../interfaces/experiment-agent-identity';
import type { ClaimedExperiment } from '../interfaces/internal/experiment-records';
import { experimentError, experimentName, invalidExperimentPlan, isOrdinaryExperimentId, maxExperimentCases, parseExperimentDraft } from '../validation/experiment-input';
import { isEvaluatorExecutionFailure, sameExperimentEvaluator, trackOrdinaryCase } from './experiment-case-progress';
import { readExperimentCaseContext, readExperimentCaseInputs } from './experiment-case-context';
import { findModelComparison } from './experiment-model-comparison';
import { validateExperimentWatchEvaluators } from './experiment-watch';
import type { CaseProgressUpdate, ExperimentTrajectoryReader, ExperimentServiceDependencies } from '../interfaces/internal/experiments';
import type { CustomExperimentEvaluators } from '../interfaces/internal/trajectory-custom-evaluators';
import { conversationTurns } from '../validation/dataset-jsonl';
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

function evaluatorFailure(error: unknown, timedOut: boolean, invalidJson: boolean) {
  if (timedOut) return { code: 'EXPERIMENT_EVALUATOR_TIMEOUT', message: 'The evaluator exceeded its time limit.' };
  if (error instanceof ApplicationError) return { code: error.definition.code, message: error.definition.safeMessage };
  if (invalidJson) return { code: 'EXPERIMENT_JUDGE_OUTPUT_INVALID_JSON', message: 'The evaluator model returned invalid JSON or an unexpected structure.' };
  return { code: 'EXPERIMENT_EVALUATOR_FAILED', message: 'The evaluator could not finish scoring.' };
}

export async function evaluateWithSettings(context: WorkspaceContext, evaluator: Evaluator, input: EvaluatorInput,
  reader: EvaluationEvidenceReader, settings?: EvaluatorRunSettings, defaults?: ExperimentPlan['evaluatorDefaults']) {
  const ordinary = input.source === 'ordinary_experiment';
  const modelEvaluator = evaluator.usesModel || evaluator.source === 'custom';
  const matching = settings?.matching;
  const attemptSettings = {
    ...(ordinary && modelEvaluator && { timeoutSeconds: 300, maxRetries: 2 }),
    ...(modelEvaluator && defaults),
    ...settings,
  };
  const useAttemptPolicy = !(ordinary && evaluator.usesModel === false) &&
    (attemptSettings.timeoutSeconds !== undefined || attemptSettings.maxRetries !== undefined ||
      Boolean(settings && !matching));
  if (!ordinary && !useAttemptPolicy) {
    return evaluator.evaluate(context, matching ? { ...input, matching } : input, reader);
  }
  const maxRetries = useAttemptPolicy ? attemptSettings.maxRetries ?? 0 : 0;
  let repairPrompt: string | undefined;
  for (let attempt = 0; ; attempt++) {
    context.signal?.throwIfAborted();
    const deadline = new AbortController();
    const timer = useAttemptPolicy ? setTimeout(() => deadline.abort(), (attemptSettings.timeoutSeconds ?? 120) * 1_000) : undefined;
    const scoringComplete = () => clearTimeout(timer);
    const timeout = deadline.signal;
    const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
    let rejectAbort: (reason: unknown) => void;
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    const onAbort = () => rejectAbort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await Promise.race([aborted,
        useAttemptPolicy
          ? evaluator.evaluate({ ...context, signal }, { ...input, scoringComplete, retry: { repairPrompt }, matching }, reader)
          : evaluator.evaluate(context, matching ? { ...input, matching } : input, reader)]);
      signal.throwIfAborted();
      return useAttemptPolicy ? { ...result, evidence: { ...result.evidence, attempts: attempt + 1 } } : result;
    } catch (error) {
      context.signal?.throwIfAborted();
      const parseError = error instanceof Error && error.name === 'JudgeOutputParseError';
      if (parseError && 'repairPrompt' in error && typeof error.repairPrompt === 'string') repairPrompt = error.repairPrompt;
      const retryable = timeout.aborted || parseError || (error instanceof ApplicationError && error.definition.retryable);
      if (attempt >= maxRetries || !retryable) {
        const failure = evaluatorFailure(error, timeout.aborted, ordinary && parseError);
        return { caseId: input.caseId, evaluator: { key: evaluator.key, version: evaluator.version }, status: 'unscored' as const,
          reason: ordinary ? failure.message : failure.code, ...(ordinary && { failureCode: failure.code }),
          evidence: { attempts: attempt + 1, ...(evaluator.source === 'custom' && { evaluatorName: evaluator.name }) } };
      }
      await delay(250 * 2 ** attempt, undefined, { signal: context.signal });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export async function evaluateExperimentCase(context: WorkspaceContext, runId: string, item: ExperimentCase,
  scorers: readonly Evaluator[], runtime?: ExperimentExecutor, deviceSelection?: ExperimentDeviceSelection,
  readTrajectory?: ExperimentTrajectoryReader, evidenceOwner?: string, policy?: Pick<ExperimentPlan, 'evaluatorSettings' | 'evaluatorDefaults'>,
  execution?: { concurrency?: number; agentTimeoutSeconds?: number; collaboration?: TeamExecution }, update?: CaseProgressUpdate,
  saved?: Pick<OrdinaryCaseExecution, 'actualOutput' | 'traceId' | 'partialResults'>): Promise<CaseResult[]> {
  context.signal?.throwIfAborted();
  const scoringContext = evidenceOwner ? { ...context, principalId: evidenceOwner } : context;
  let output: EvaluationValue | undefined = saved?.actualOutput ?? item.output;
  let traceId = saved?.traceId ?? item.traceId;
  if (runtime && saved?.actualOutput === undefined) {
    const turns = item.conversation === undefined ? [] : conversationTurns(item.conversation, () => { throw invalidExperimentPlan(); });
    const conversation = turns.length > 1 ? { version: 1 as const, turns: turns.map(({ id, input }) => ({ id, input })) } : undefined;
    if (conversation && !deviceSelection) throw experimentError('MULTI_TURN_UNSUPPORTED', 'invalid-input', '所选执行目标未声明支持多轮会话。');
    const executed = await runtime.executeCase(runtime.usesOwnerModel ? scoringContext : context, { runId, caseId: item.id, prompt: item.input, ...(conversation && { conversation }), timeoutMs: (execution?.agentTimeoutSeconds ?? legacyExecutionTimeoutSeconds) * 1000,
      ...(update && { waitingForTrace: () => update({ phase: 'trace' }) }),
      ...((execution?.concurrency ?? 1) > 1 && { parallelCases: true }), ...(execution?.collaboration && { collaboration: execution.collaboration }), deviceSelection });
    output = executed.text;
    traceId = executed.traceId;
    await update?.({ phase: 'evaluation', traceId, actualOutput: executed.text });
  }
  const results: CaseResult[] = [...(saved?.partialResults ?? [])];
  const pending = scorers.filter(evaluator => !results.some(result => sameExperimentEvaluator(result.evaluator, evaluator)));
  const needsTrajectory = !!execution?.collaboration || pending.some(evaluator => evaluator.readsOptionalTrajectory || evaluator.required.includes('trajectory'));
  const frozen = pending.length && traceId && readTrajectory && (item.artifact || needsTrajectory) ? await readTrajectory(
    scoringContext, traceId, runtime ? undefined : item.artifact, 'experiment-result:' + hash(JSON.stringify([runId, item.id, traceId])), !!execution?.collaboration,
  ) : undefined;
  for (const evaluator of pending) {
    context.signal?.throwIfAborted();
    await update?.({ evaluator, state: 'running' });
    if (evaluator.required.includes('trajectory') && !frozen) {
      const result: CaseResult = { caseId: item.id, evaluator: { key: evaluator.key, version: evaluator.version }, status: 'unscored',
        reason: '没有可读取的 Trace 证据。', traceId };
      results.push(result);
      await update?.({ evaluator, state: 'unscored', result });
      continue;
    }
    const { caseContext, conversation, skillTrigger, faultInjectionType } = item;
    const configured = policy?.evaluatorSettings?.find(setting => setting.key === evaluator.key && setting.version === evaluator.version)
      ?? (evaluator.source === 'custom' ? { key: evaluator.key, version: evaluator.version } : undefined);
    const evaluated = await evaluateWithSettings(scoringContext, evaluator, { caseId: item.id, ...(policy && { source: 'ordinary_experiment' as const }),
      taskInput: evaluator.source === 'custom' && item.artifact ? item.recordedInput : item.input,
      datasetInput: item.datasetInput,
      allowMissingReference: item.allowMissingReference, evaluationFocus: item.evaluationFocus,
      output, reference: item.reference, referenceDatasetId: item.referenceDatasetId, referencePoints: item.referencePoints, referenceTrajectory: item.referenceTrajectory, caseContext, conversation, skillTrigger, faultInjectionType, trajectory: frozen?.trajectory },
    frozen ? evaluator.key === 'preset-team-checks' ? frozen.reader : { read: frozen.reader.read.bind(frozen.reader) }
      : noTrajectory, configured, policy?.evaluatorDefaults);
    const result = { ...evaluated, traceId, ...(execution?.collaboration && frozen?.snapshot && { teamSnapshot: frozen.snapshot }) };
    results.push(result);
    await update?.({ evaluator, state: isEvaluatorExecutionFailure(result) ? 'failed' : result.status, result });
  }
  if (runtime && typeof output === 'string' && results.length) {
    // Store the execution output once per case in the same checkpoint as its scores.
    results[0] = { ...results[0], actualOutput: output };
  }
  return results;
}

export function createExperimentService({
  records, datasets, evaluators, customEvaluators, evidence, runtimes, agentVersions, comparisonTraces, listDeviceExecutionTargets = async () => ({ agents: [] }),
  readTraceSources, scoreWatchCase, reporter, instanceId, leaseMs,
}: ExperimentServiceDependencies):
  ExperimentService & { workOnce(context: WorkspaceContext, onClaimed?: () => void): Promise<boolean> } {
  function legacyTracePlan(plan: ExperimentPlan) {
    return plan.mode === 'score_only' && !plan.watch && !plan.comparison && !plan.sourceAgent ? plan : undefined;
  }

  async function resolveLegacyTraceSources(context: WorkspaceContext, items: readonly Experiment[]): Promise<readonly Experiment[]> {
    if (!readTraceSources) return items;
    const traceIds = [...new Set(items.flatMap(({ plan }) => legacyTracePlan(plan)?.evidence.map(item => item.traceId) ?? []))];
    if (!traceIds.length) return items;
    let traces: Awaited<ReturnType<typeof readTraceSources>>;
    try {
      traces = await readTraceSources(context, traceIds);
    } catch (error) {
      context.signal?.throwIfAborted();
      if (!(error instanceof ApplicationError) || error.definition.category !== 'unavailable') throw error;
      reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId });
      return items;
    }
    const byId = new Map(traces.map(trace => [trace.traceId, trace]));
    return items.map(item => {
      const plan = legacyTracePlan(item.plan);
      if (!plan) return item;
      let sourceAgent: ExperimentTraceAgent | undefined;
      for (const { traceId, revision } of plan.evidence) {
        const trace = byId.get(traceId);
        const traceAgentName = trace?.agentName?.trim();
        if (!traceAgentName || traceAgentName.toLowerCase() === 'unknown' || trace?.traceRevision !== revision) return item;
        const agentHarness = experimentHarness(trace.framework) || experimentHarness(trace.platform);
        const agentName = experimentAgentName(agentHarness, traceAgentName);
        if (sourceAgent && (sourceAgent.agentName !== agentName || sourceAgent.agentHarness !== agentHarness)) return item;
        sourceAgent ??= { agentName, agentHarness, ...(traceAgentName !== agentName && { traceAgentName }) };
      }
      return sourceAgent ? { ...item, plan: { ...plan, sourceAgent } } : item;
    });
  }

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
      const multiTurn = cases.some(item => Array.isArray(item.values.turns) && item.values.turns.length > 1);
      const unsupportedConversation = () => experimentError('MULTI_TURN_UNSUPPORTED', 'invalid-input', '所选执行目标未声明支持多轮会话。');
      if (multiTurn && plan.mode !== 'device_execute_then_score') throw unsupportedConversation();
      const provider = getRuntime(plan.executionTarget);
      let agentLabel: string | undefined;
      if (plan.mode === 'device_execute_then_score') {
        const { clientId, platform, agent, model } = plan.deviceSelection;
        const { agents } = await listDeviceExecutionTargets(context);
        const matchesTarget = (item: ExperimentDeviceTarget) => item.targetKey === plan.executionTarget &&
          item.clientId === clientId && item.platform === platform && item.agent === agent;
        const candidate = agents.find(entry => entry.targets.some(matchesTarget));
        const target = candidate?.targets.find(matchesTarget);
        if (!target?.supportsGenericTrace || (plan.collaboration && !matchesTeamAsset(target.teamAssets, plan.collaboration.assetRef)) || (dataset.datasetKind === 'reliability' && !target.supportsFaultInjection) ||
            (model && !target.models.some(item => item.id === model))) {
          throw experimentError('EXPERIMENT_DEVICE_TARGET_UNAVAILABLE', 'invalid-input', '所选设备、Agent 或模型当前不可用于实验执行。');
        }
        if (plan.collaboration && (availableTeams(target.teamQuota) ?? Infinity) < cases.length) {
          throw experimentError('EXPERIMENT_TEAM_CAPACITY', 'invalid-input', '企业版剩余团队名额不足以运行所选用例。');
        }
        if (multiTurn && !target.supportsMultiTurn) throw unsupportedConversation();
        if (platform === 'openjiuwen' && isEnterpriseEvaluationAgent(agent) && candidate?.label !== agent) {
          agentLabel = candidate?.label;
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
        ...plan, ...pinned, ...(agentLabel && { agentLabel }), runtimeVersion: provider.version,
        concurrency: plan.concurrency ?? ordinaryExecutionLimits.defaultConcurrency,
        agentTimeoutSeconds: plan.agentTimeoutSeconds ?? ordinaryExecutionLimits.defaultTimeoutSeconds,
        cases: cases.map(item => ({
          id: item.id, input: item.input, datasetInput: item.input, reference: item.expectedOutput, ...readExperimentCaseInputs(item, dataset.targetSkill, undefined, dataset.id),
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
      const groupKey = selection.executionSpanId ? snapshotKey + ':' + selection.executionSpanId : snapshotKey;
      const group = groups.get(groupKey);
      if (group) group.push(selection);
      else groups.set(groupKey, [selection]);
    }
    const pinnedCases = new Map<string, ExperimentCase>();
    const sourceVersions = new Map<string, DatasetVersion>();
    if (dataset) sourceVersions.set(dataset.id + '@' + dataset.revision, dataset);
    let storedBytes = 0;
    for (const [snapshotKey, selections] of groups) {
      const includeTeam = !selections[0].executionSpanId && plan.evaluators.some(ref => ref.key === 'preset-team-checks');
      const snapshot = await evidence.readOutputs(context, { ...selections[0], ...(includeTeam && { includeTeam }) }, snapshotKey);
      for (const { caseId, spanId, traceId, referenceOutput, contextSource, inputSource, comparisonCaseId } of selections) {
        const item = comparisonCaseId ? byInput.get(byPairId.get(comparisonCaseId) ?? '') : byCaseId.get(caseId);
        const output = snapshot.outputs.get(spanId);
        if (output == null && (!allowMissingOutput || !snapshot.outputs.has(spanId))) {
          throw experimentError('EXPERIMENT_TRACE_OUTPUT_MISSING', 'invalid-input', '所选 Span 没有可评分的输出。');
        }
        const { caseContext: frozenContext, ...caseInputs } = readExperimentCaseInputs(item, dataset?.targetSkill, referenceOutput, dataset?.id);
        let caseContext = frozenContext;
        async function sourceCaseFor(ref: NonNullable<typeof contextSource>) {
          const { id, revision, digest } = ref.dataset;
          const sourceKey = id + '@' + revision;
          const source = sourceVersions.get(sourceKey) ?? await datasets.get(context, id, revision);
          sourceVersions.set(sourceKey, source);
          const sourceCase = source.cases.find(caseData => caseData.id === ref.caseId);
          if (digest !== source.digest || !sourceCase) {
            throw experimentError('EXPERIMENT_CONTEXT_SOURCE_CHANGED', 'conflict', '工具与 Skill 目录与指定的评测集版本不一致。');
          }
          return sourceCase;
        }
        if (contextSource) {
          caseContext = readExperimentCaseContext((await sourceCaseFor(contextSource)).values);
          if (!caseContext) throw invalidExperimentPlan();
        }
        const datasetInput = inputSource ? (await sourceCaseFor(inputSource)).input : item?.input;
        const recordedInput = (snapshot.inputForSpan ? snapshot.inputForSpan(spanId) : snapshot.input) ?? '';
        const pinned = { id: caseId, input: item?.input ?? recordedInput,
          ...(customEvaluatorSnapshots.length && { recordedInput }), datasetInput, reference: referenceOutput ?? item?.expectedOutput ?? '', output: output ?? null,
          artifact: snapshot.artifact, traceId, ...caseInputs, ...(pairing && { allowMissingReference: true }), ...(caseContext && { caseContext }) };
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

  async function run(context: WorkspaceContext, { jobId, plan, savedCaseIds, failedCaseIds, ownerId, caseProgress }: ClaimedExperiment, leaseToken: string) {
    const watch = plan.mode === 'score_only' && plan.watch;
    if (watch && !scoreWatchCase) {
      throw experimentError('EXPERIMENT_WATCH_UNAVAILABLE', 'unavailable', '持续评估当前不可用。');
    }
    const scorers = watch ? [] : getExperimentEvaluators(evaluators, plan.evaluators, Boolean(evidence.readTrajectory),
      plan.customEvaluatorSnapshots, customEvaluators);
    const provider = plan.mode !== 'score_only' ? getRuntime(plan.executionTarget, plan.runtimeVersion) : undefined;
    const selection = plan.mode === 'device_execute_then_score' ? plan.deviceSelection : undefined;
    const execution = plan.mode === 'score_only' ? undefined : plan;
    const width = execution?.concurrency ?? 1;
    const settled = new Set([...savedCaseIds, ...failedCaseIds]);
    const pending = plan.cases.filter(item => !settled.has(item.id));
    let hasFailedEvaluator = failedCaseIds.length > 0;
    let firstFailure: PromiseRejectedResult | undefined;
    for (let start = 0; start < pending.length; start += width) {
      context.signal?.throwIfAborted();
      const batch = pending.slice(start, start + width);
      const completed = await Promise.allSettled(batch.map(async item => {
        const saved = caseProgress && Object.hasOwn(caseProgress, item.id) ? caseProgress[item.id] : undefined;
        const results = await trackOrdinaryCase(plan.evaluators, Boolean(provider),
          progress => {
            context.signal?.throwIfAborted();
            return records.recordCaseProgress(context, jobId, leaseToken, item.id, progress);
          },
          update => watch && scoreWatchCase
            ? scoreWatchCase({ ...context, principalId: ownerId }, plan.evaluators, item,
              (evaluator, state, result) => update({ evaluator, state, result }), saved?.partialResults)
            : evaluateExperimentCase(context, jobId, item, scorers, provider, selection, evidence.readTrajectory, ownerId, plan, execution, update, saved),
          saved);
        context.signal?.throwIfAborted();
        if (results.some(isEvaluatorExecutionFailure)) hasFailedEvaluator = true;
        return records.checkpointCase(context, jobId, leaseToken, item.id, results);
      }));
      context.signal?.throwIfAborted();
      if (completed.some(result => result.status === 'fulfilled' && !result.value)) return false;
      firstFailure ??= completed.find(result => result.status === 'rejected');
    }
    if (firstFailure) throw firstFailure.reason;
    if (hasFailedEvaluator) throw experimentError('EXPERIMENT_CASE_FAILED', 'upstream-failure', '部分用例执行失败。');
    return true;
  }

  return {
    async list(context, ids) {
      return resolveLegacyTraceSources(context, await records.list(context, ids));
    },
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
      const [experiment] = await resolveLegacyTraceSources(context, [report.experiment]);
      return { ...report, experiment };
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
    async workOnce(context, onClaimed) {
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
        onClaimed?.();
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

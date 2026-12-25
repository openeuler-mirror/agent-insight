import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type {
  ExperimentRetryBase, ExperimentRetryOutcome, ExperimentRetryService, ExperimentRetryTarget,
} from '../interfaces/experiment-retry-service';
import { experimentError, isOrdinaryExperimentId, parseExperimentRetryKey } from '../validation/experiment-input';
import { prepareGrading } from './sandbox-scoring';
import { managedExperimentResultId, pinnedTeamSnapshot } from './experiment-management';
import type { OrdinaryCaseExecution } from '../interfaces/experiment-service';
import { isEvaluatorExecutionFailure, trackOrdinaryCase } from './experiment-case-progress';
import { canScoreWithoutTraceOutput, evaluateExperimentCase, getExperimentEvaluators } from './experiments';
import { validateExperimentWatchEvaluators } from './experiment-watch';
import type { ExperimentRetryDependencies } from '../interfaces/internal/experiment-retries';
import { savedExecutionOutput } from './experiment-case-context';
import { traceJobOutput } from './evaluation-jobs';

function select(id: string, target: ExperimentRetryTarget, { state, plan, results }: ExperimentRetryBase) {
  if (state === 'cancelled') {
    throw experimentError('EXPERIMENT_RETRY_CANCELLED_UNSUPPORTED', 'conflict', '已取消的普通实验需要新建运行。');
  }
  if (state !== 'completed' && state !== 'failed') {
    throw experimentError('EXPERIMENT_RETRY_STATE_CONFLICT', 'conflict', '请等待原实验结束后再重试。');
  }
  if (target.kind === 'result') {
    const result = results.find(row => managedExperimentResultId(id, row) === target.id);
    if (!result) throw experimentError('EXPERIMENT_RESULT_NOT_FOUND', 'not-found', '未找到该实验的评分结果。');
    return { caseId: result.caseId, refs: [result.evaluator] };
  }

  const pinned = plan.cases.find(item => item.id === target.id);
  if (!pinned) throw experimentError('EXPERIMENT_CASE_NOT_FOUND', 'not-found', '未找到该实验的用例。');
  if (plan.mode !== 'score_only') {
    if (!plan.runtimeVersion) throw experimentError('EXPERIMENT_RUNTIME_UNAVAILABLE', 'unavailable', '该实验执行端或版本当前未配置。');
    return { caseId: pinned.id, refs: plan.evaluators, runtimeKey: plan.executionTarget + '@' + plan.runtimeVersion };
  }
  const scored = new Set(results.filter(row => row.caseId === pinned.id && row.status === 'scored')
    .map(row => JSON.stringify([row.evaluator.key, row.evaluator.version])));
  const refs = plan.evaluators.filter(ref => !scored.has(JSON.stringify([ref.key, ref.version])));
  if (!refs.length) throw experimentError('EXPERIMENT_RETRY_NO_FAILED_RESULTS', 'conflict', '该用例没有可以重试的评分。');
  return { caseId: pinned.id, refs };
}

export function createExperimentRetries({ records, evaluators, customEvaluators, runtimes, scoreWatchCase, readTrajectory, readTrace, resolveSourceTrace, reporter, instanceId, leaseMs }: ExperimentRetryDependencies):
  ExperimentRetryService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  const runtimeByKey = new Map(runtimes.map(runtime => [runtime.key + '@' + runtime.version, runtime]));
  return {
    async retry(context, id, target, key) {
      if (!isOrdinaryExperimentId(id)) throw experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');
      if (!target.id.trim() || target.id.length > 256 || /[\x00-\x1f\x7f]/.test(target.id)) {
        throw experimentError('EXPERIMENT_RETRY_TARGET_INVALID', 'invalid-input', '重试目标编号无效。');
      }
      const operation = parseExperimentRetryKey(key);
      const saved = await records.findReceipt(context, id, target, operation);
      if (saved) return saved;
      await prepareGrading(evaluators);
      return records.enqueue(context, id, target, operation, base => {
        const selected = select(id, target, base);
        if (base.plan.mode === 'score_only' && base.plan.watch) {
          if (!scoreWatchCase) throw experimentError('EXPERIMENT_WATCH_UNAVAILABLE', 'unavailable', '持续评估当前不可用。');
          validateExperimentWatchEvaluators(selected.refs);
        } else {
          const scorers = getExperimentEvaluators(evaluators, selected.refs, Boolean(readTrajectory), base.plan.customEvaluatorSnapshots, customEvaluators);
          if (base.plan.mode === 'score_only') {
            const item = base.plan.cases.find(row => row.id === selected.caseId);
            if (item?.output == null && !(item?.traceId && item.artifact && canScoreWithoutTraceOutput(scorers))) {
              throw experimentError('EXPERIMENT_RETRY_EVIDENCE_REQUIRED', 'conflict', '该用例缺少所选评估器需要的原始输出或 Trace。');
            }
          } else if (target.kind === 'result') {
            const rows = base.results.filter(result => result.caseId === selected.caseId);
            const hasTrace = rows.some(result => result.traceId);
            if ((savedExecutionOutput(rows) === undefined && !(hasTrace && readTrace)) ||
                (scorers.some(scorer => scorer.required.includes('trajectory')) && !hasTrace &&
                  !(resolveSourceTrace && rows.some(row => row.sourceTrial)))) {
              throw experimentError('EXPERIMENT_RETRY_EVIDENCE_REQUIRED', 'conflict', '该结果没有已保存的原始输出或所需 Trace，请重跑整个用例。');
            }
          }
        }
        if (selected.runtimeKey && !runtimeByKey.has(selected.runtimeKey)) {
          throw experimentError('EXPERIMENT_RUNTIME_UNAVAILABLE', 'unavailable', '该实验执行端或版本当前未配置。');
        }
        return selected;
      });
    },
    recent: records.recent,
    async workOnce(context) {
      const retry = await records.claim(context, [...runtimeByKey.keys()], leaseMs);
      if (!retry) return false;
      const controller = new AbortController();
      const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
      let renewal: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (renewal || signal.aborted) return;
        renewal = records.renew(context, retry, leaseMs).then(active => {
          if (!active) controller.abort();
        }).catch(() => controller.abort()).finally(() => { renewal = undefined; });
      }, Math.max(1, Math.floor(leaseMs / 3)));
      let outcome: ExperimentRetryOutcome;
      let finalProgress: OrdinaryCaseExecution | undefined;
      let failureProgress: OrdinaryCaseExecution | undefined;
      try {
        const pinned = retry.plan.cases.find(item => item.id === retry.caseId);
        if (!pinned) throw new Error('Retry case was removed from the saved experiment plan');
        const runtime = retry.runtimeKey && runtimeByKey.get(retry.runtimeKey);
        if (retry.runtimeKey && !runtime) throw new Error('Pinned runtime is unavailable');
        const worker = { ...context, signal };
        let item = pinned;
        let preserveOutput: string | undefined;
        if (retry.plan.mode !== 'score_only' && retry.previousResults) {
          const rows = retry.previousResults;
          const sourceTrial = rows.find(row => row.sourceTrial)?.sourceTrial;
          // Jiuwen can finish before its independently exported session is indexed.
          const traceId = rows.find(row => row.traceId)?.traceId ??
            (sourceTrial && await resolveSourceTrace?.({ ...worker, principalId: retry.ownerId }, sourceTrial));
          let output = savedExecutionOutput(rows);
          if (output === undefined && traceId && readTrace) {
            const trace = await readTrace({ ...worker, principalId: retry.ownerId }, traceId);
            const recovered = traceJobOutput(trace.spans, trace.rootSpanId);
            if (typeof recovered === 'string') output = recovered;
          }
          if (output === undefined) throw experimentError('EXPERIMENT_RETRY_EVIDENCE_REQUIRED', 'conflict', '该结果没有已保存的原始输出，请重跑整个用例。');
          item = { ...pinned, output, traceId, sourceTrial };
          const holder = rows.find(row => typeof row.actualOutput === 'string');
          if (!holder || retry.refs.some(ref => ref.key === holder.evaluator.key && ref.version === holder.evaluator.version)) preserveOutput = output;
        }
        const results = await trackOrdinaryCase(retry.refs, Boolean(runtime),
          async progress => {
            const { actualOutput: _output, partialResults: _results, ...status } = progress;
            finalProgress = status;
            worker.signal.throwIfAborted();
            await records.recordCaseProgress(worker, retry, progress);
          },
          async update => {
            if (retry.previousResults && typeof item.output === 'string') {
              await update({ traceId: item.traceId, actualOutput: item.output });
            }
            if (retry.plan.mode === 'score_only' && retry.plan.watch && scoreWatchCase) {
              return scoreWatchCase({ ...worker, principalId: retry.ownerId }, retry.refs, pinned,
                (evaluator, state, result) => update({ evaluator, state, result }), retry.progress?.partialResults);
            }
            // A single-result retry must use exactly the artifact that produced the other scores.
            const snapshot = retry.previousResults && pinnedTeamSnapshot(retry.previousResults);
            const reader: typeof readTrajectory = snapshot && readTrajectory ? async (ctx, id, _artifact, key, team) => {
              if (id !== snapshot.traceId) throw experimentError('EXPERIMENT_EVIDENCE_MISMATCH', 'conflict', '评分快照与执行记录不匹配。');
              const frozen = await readTrajectory(ctx, id, snapshot.artifact, key, team);
              return frozen && { ...frozen, snapshot };
            } : readTrajectory;
            return evaluateExperimentCase(worker, retry.id, item, getExperimentEvaluators(evaluators, retry.refs, Boolean(readTrajectory),
              retry.plan.customEvaluatorSnapshots, customEvaluators),
              runtime || undefined, retry.plan.mode === 'device_execute_then_score' ? retry.plan.deviceSelection : undefined,
              reader, retry.ownerId, retry.plan, retry.plan.mode === 'score_only' ? undefined : retry.plan, update, retry.progress);
          }, retry.progress);
        if (results.length !== retry.refs.length || results.some((row, index) => row.caseId !== retry.caseId ||
          row.evaluator.key !== retry.refs[index].key || row.evaluator.version !== retry.refs[index].version)) {
          throw new Error('Evaluator returned an unexpected result identity');
        }
        const failure = results.find(isEvaluatorExecutionFailure);
        if (failure) {
          if (finalProgress) failureProgress = { ...finalProgress, phase: 'evaluation', failed: true,
            failure: { code: failure.failureCode, message: failure.reason } };
          throw experimentError(failure.failureCode, 'upstream-failure', failure.reason);
        }
        if (preserveOutput !== undefined && results.length) results[0] = { ...results[0], actualOutput: preserveOutput };
        outcome = { results, progress: finalProgress };
      } catch (error) {
        if (signal.aborted) return true;
        outcome = { error: reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId, jobId: retry.id }).response,
          progress: failureProgress };
      } finally {
        clearInterval(timer);
        await renewal;
      }
      if (!signal.aborted) await records.finish(context, retry, outcome);
      return true;
    },
  };
}

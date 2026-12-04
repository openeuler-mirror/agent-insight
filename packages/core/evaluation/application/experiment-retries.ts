import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { EvaluatorRegistry } from '../interfaces/evaluation-service';
import type { ExperimentExecutor } from '../interfaces/experiment-service';
import type {
  ExperimentRetryBase, ExperimentRetryOutcome, ExperimentRetryRecords, ExperimentRetryService, ExperimentRetryTarget,
} from '../interfaces/experiment-retry-service';
import { experimentError, isOrdinaryExperimentId, parseExperimentRetryKey } from '../validation/experiment-input';
import { managedExperimentResultId } from './experiment-management';
import { evaluateExperimentCase, getExperimentEvaluators, type ExperimentTrajectoryReader } from './experiments';
import { validateExperimentWatchEvaluators, type ScoreExperimentWatchCase } from './experiment-watch';

interface Dependencies {
  records: ExperimentRetryRecords;
  evaluators: EvaluatorRegistry;
  runtimes: readonly ExperimentExecutor[];
  scoreWatchCase?: ScoreExperimentWatchCase;
  readTrajectory?: ExperimentTrajectoryReader;
  reporter: ErrorReporter;
  instanceId: string;
  leaseMs: number;
}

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
    const pinned = plan.cases.find(item => item.id === result.caseId);
    if (plan.mode !== 'score_only' || pinned?.output == null) {
      throw experimentError('EXPERIMENT_RETRY_EVIDENCE_REQUIRED', 'conflict', '该结果没有已保存的原始输出，请重跑整个用例。');
    }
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
  if (pinned.output == null) throw experimentError('EXPERIMENT_RETRY_EVIDENCE_REQUIRED', 'conflict', '该用例没有已保存的原始输出。');
  return { caseId: pinned.id, refs };
}

export function createExperimentRetries({ records, evaluators, runtimes, scoreWatchCase, readTrajectory, reporter, instanceId, leaseMs }: Dependencies):
  ExperimentRetryService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  const runtimeByKey = new Map(runtimes.map(runtime => [runtime.key + '@' + runtime.version, runtime]));
  return {
    retry(context, id, target, key) {
      if (!isOrdinaryExperimentId(id)) throw experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');
      if (!target.id.trim() || target.id.length > 256 || /[\x00-\x1f\x7f]/.test(target.id)) {
        throw experimentError('EXPERIMENT_RETRY_TARGET_INVALID', 'invalid-input', '重试目标编号无效。');
      }
      return records.enqueue(context, id, target, parseExperimentRetryKey(key), base => {
        const selected = select(id, target, base);
        if (base.plan.mode === 'score_only' && base.plan.watch) {
          if (!scoreWatchCase) throw experimentError('EXPERIMENT_WATCH_UNAVAILABLE', 'unavailable', '持续评估当前不可用。');
          validateExperimentWatchEvaluators(selected.refs);
        } else getExperimentEvaluators(evaluators, selected.refs, Boolean(readTrajectory));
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
      try {
        const pinned = retry.plan.cases.find(item => item.id === retry.caseId);
        if (!pinned) throw new Error('Retry case was removed from the saved experiment plan');
        const runtime = retry.runtimeKey && runtimeByKey.get(retry.runtimeKey);
        if (retry.runtimeKey && !runtime) throw new Error('Pinned runtime is unavailable');
        const worker = { ...context, signal };
        const results = retry.plan.mode === 'score_only' && retry.plan.watch && scoreWatchCase
          ? await scoreWatchCase({ ...worker, principalId: retry.ownerId }, retry.refs, pinned)
          : await evaluateExperimentCase(worker, retry.id, pinned, getExperimentEvaluators(evaluators, retry.refs, Boolean(readTrajectory)),
            runtime || undefined, retry.plan.mode === 'device_execute_then_score' ? retry.plan.deviceSelection : undefined,
            readTrajectory, retry.ownerId);
        if (results.some((row, index) => row.caseId !== retry.caseId ||
          row.evaluator.key !== retry.refs[index].key || row.evaluator.version !== retry.refs[index].version)) {
          throw new Error('Evaluator returned an unexpected result identity');
        }
        outcome = { results };
      } catch (error) {
        if (signal.aborted) return true;
        outcome = { error: reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId, jobId: retry.id }).response };
      } finally {
        clearInterval(timer);
        await renewal;
      }
      if (!signal.aborted) await records.finish(context, retry, outcome);
      return true;
    },
  };
}

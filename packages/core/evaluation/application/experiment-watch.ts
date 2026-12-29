import { matchesExperimentTraceAgent, specificWatchAgent } from '../interfaces/experiment-agent-identity';
import { sameExperimentEvaluator } from './experiment-case-progress';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationSpan, ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { EvaluationValue, EvaluatorRef } from '../interfaces/evaluation-service';
import { experimentError } from '../validation/experiment-input';
import type { CaseResult, ExperimentCase } from '../interfaces/experiment-service';
import { scoreCaseItems } from './sandbox-scoring';
import { taskCompletion, trajectoryQuality } from './trajectory-judge';
import { summarizeTrajectoryEvidence } from './trajectory-native';
import type { ExperimentWatchDependencies, ScoreExperimentWatchCase, WatchEvaluatorProgress, ExperimentWatchClaim } from '../interfaces/internal/experiment-watch';

export function validateExperimentWatchEvaluators(evaluators: readonly EvaluatorRef[]) {
  if (!evaluators.length || evaluators.some(ref => ref.version !== '1.0.0' ||
      ref.key !== trajectoryQuality && ref.key !== taskCompletion)) {
    throw experimentError('EXPERIMENT_WATCH_EVALUATOR_UNAVAILABLE', 'invalid-input', '持续评估需要轨迹质量或任务完成度评估器。');
  }
}

function hasOutput(value: ObservationSpan['attributes'][string] | undefined): value is NonNullable<ObservationSpan['attributes'][string]> {
  return value != null && (typeof value !== 'string' || !!value.trim());
}

export function outputSpan(trace: Pick<ObservationTraceDetail, 'spans' | 'rootSpanId'>) {
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  if (!root || root.parentSpanId) return;
  const rootOutput = [root.attributes.finalResult, root.attributes.output, root.attributes['output.value']].find(hasOutput);
  if (rootOutput !== undefined) return { id: root.spanId, value: rootOutput };
  const assistant = trace.spans.filter(span => span.attributes.role === 'assistant' || span.attributes['agent_insight.framework.output'] != null)
    .sort((a, b) => b.startTimeUnixNano.length - a.startTimeUnixNano.length ||
      b.startTimeUnixNano.localeCompare(a.startTimeUnixNano) || b.spanId.localeCompare(a.spanId));
  for (const span of assistant) {
    const value = [span.attributes['agent_insight.framework.output'], span.attributes.output,
      span.attributes['output.value'], span.attributes.content].find(hasOutput);
    if (value !== undefined) return { id: span.spanId, value };
  }
}

export function createExperimentWatch({ records, observation, projection, readFrozenSpans, evaluators, reporter, leaseMs }: ExperimentWatchDependencies) {
  async function score(context: WorkspaceContext, refs: readonly EvaluatorRef[], item: ExperimentCase,
    spans: readonly ObservationSpan[], onEvaluator?: WatchEvaluatorProgress): Promise<CaseResult[]> {
    validateExperimentWatchEvaluators(refs);
    const rows: CaseResult[] = [];
    for (const ref of refs) await onEvaluator?.(ref, 'running');
    try {
      const jobs = refs.map(ref => {
        const evaluator = evaluators.get(ref);
        if (!evaluator) throw new Error('Unknown watch evaluator');
        return { evaluator, input: { caseId: item.id, allowMissingReference: true, taskInput: item.input, datasetInput: item.datasetInput, output: item.output,
          reference: item.reference, referencePoints: item.referencePoints, referenceTrajectory: item.referenceTrajectory,
          trajectory: { artifact: item.artifact!, traceId: item.traceId } } };
      });
      const results = await scoreCaseItems(context, jobs, { read: async () => ({ items: spans as unknown as EvaluationValue[] }) });
      for (const result of results) rows.push({ ...result, traceId: item.traceId });
    } catch (error) {
      context.signal?.throwIfAborted();
      const { response } = reporter.capture(error, { module: 'evaluation-experiment-watch', requestId: context.requestId });
      for (const ref of refs) rows.push({ caseId: item.id, evaluator: ref, traceId: item.traceId, status: 'unscored',
        reason: response.code, evidence: { errorId: response.error_id } });
    }
    for (const row of rows) await onEvaluator?.(row.evaluator, row.status, row);
    return rows;
  }

  const scoreFrozenCase: ScoreExperimentWatchCase = async (context, refs, item, onEvaluator, saved = []) => {
    const remaining = refs.filter(ref => !saved.some(result => sameExperimentEvaluator(result.evaluator, ref)));
    if (!remaining.length) return [...saved];
    if (!item.artifact || !item.traceId) {
      throw experimentError('EXPERIMENT_TRACE_OUTPUT_MISSING', 'invalid-input', '持续评估用例缺少已固定的 Trace。');
    }
    const spans = await readFrozenSpans(context, item.artifact, item.traceId);
    return [...saved, ...await score(context, remaining, item, spans, onEvaluator)];
  };

  async function scan(context: WorkspaceContext, claim: ExperimentWatchClaim) {
    const { plan } = claim;
    if (plan.mode !== 'score_only' || !plan.watch) return;
    const selectedAgent = specificWatchAgent(plan.watch);
    const page = await observation.listIndexedTraceDetails(context, { cursor: claim.cursor, limit: 50, ownReceiptsOnly: true });
    const seen = new Set(plan.evidence.map(item => item.traceId));
    for (const trace of page.items) {
      context.signal?.throwIfAborted();
      if (seen.has(trace.traceId) || trace.startedAt <= claim.enabledAt || trace.status !== 'success' || trace.indexing) continue;
      const root = projection.summarize(trace).find(row => !row.isSubagent);
      if (!root || (selectedAgent && !matchesExperimentTraceAgent(selectedAgent, root.agentName, root.framework, root.platform))) continue;
      if (!outputSpan(trace)) continue;
      const frozen = await observation.freeze(context, trace.traceId, { revision: trace.revision },
        'experiment-watch:' + claim.id + ':' + trace.revision).catch(error => {
        if (!(error instanceof ApplicationError) || !['not-found', 'conflict', 'payload-too-large'].includes(error.definition.category)) throw error;
        return undefined;
      });
      if (!frozen) continue;
      const spans = await readFrozenSpans(context, frozen.artifact, trace.traceId);
      const pinned = { spans, rootSpanId: trace.rootSpanId };
      const output = outputSpan(pinned);
      if (!output) continue;
      const id = 'watch-' + trace.traceId;
      const source = summarizeTrajectoryEvidence(pinned);
      const item = { id, traceId: trace.traceId, artifact: frozen.artifact, reference: '',
        input: source.caseInput, output: output.value };
      const results = await score(context, plan.evaluators, item, spans);
      context.signal?.throwIfAborted();
      const selection = { caseId: id, traceId: trace.traceId, revision: trace.revision, spanId: output.id };
      if (!await records.add(context, claim, { selection, item, results })) return;
      seen.add(trace.traceId);
    }
    await records.advance(context, claim, page.nextCursor ?? '');
  }

  return {
    isEnabled: records.isEnabled,
    stop: records.stop,
    scoreFrozenCase,
    async workOnce(context: WorkspaceContext) {
      const claim = await records.claim(context, leaseMs);
      if (!claim) return false;
      const lease = new AbortController();
      const signal = context.signal ? AbortSignal.any([context.signal, lease.signal]) : lease.signal;
      let renewal: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (renewal || signal.aborted) return;
        renewal = records.renew(context, claim, leaseMs).then(active => { if (!active) lease.abort(); })
          .catch(() => lease.abort()).finally(() => { renewal = undefined; });
      }, Math.max(1, Math.floor(leaseMs / 3)));
      try {
        await scan({ ...context, principalId: claim.ownerId, signal }, claim);
      } catch (error) {
        if (!signal.aborted) {
          reporter.capture(error, { module: 'evaluation-experiment-watch', requestId: context.requestId, jobId: claim.id });
          await records.advance(context, claim, '');
        }
      } finally {
        clearInterval(timer);
        await renewal;
      }
      return true;
    },
  };
}

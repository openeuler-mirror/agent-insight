import { matchesExperimentTraceAgent } from '../interfaces/experiment-agent-identity';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ObservationExecutionProjection } from '../../observation/interfaces/observation-browser-service';
import type { ObservationService, ObservationSpan, ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { EvaluatorRef } from '../interfaces/evaluation-service';
import { experimentError } from '../validation/experiment-input';
import type { CaseResult, ExperimentCase, FrozenExperimentPlan, ScoreExperimentCase } from '../interfaces/experiment-service';
import type { ExperimentWatchService } from '../interfaces/experiment-watch-service';
import { evaluateNativeTrajectory, taskCompletion, trajectoryQuality, type TrajectoryJudge, type TrajectoryJudgementInput } from './trajectory-judge';
import { summarizeTrajectoryEvidence } from './trajectory-native';

export interface ExperimentWatchClaim {
  readonly id: string;
  readonly ownerId: string;
  readonly token: string;
  readonly enabledAt: string;
  readonly cursor: string;
  readonly plan: FrozenExperimentPlan;
}

interface WatchAddition {
  readonly selection: ScoreExperimentCase;
  readonly item: ExperimentCase;
  readonly results: readonly CaseResult[];
}

export interface ExperimentWatchRecords extends ExperimentWatchService {
  claim(context: WorkspaceContext, leaseMs: number): Promise<ExperimentWatchClaim | undefined>;
  renew(context: WorkspaceContext, watch: ExperimentWatchClaim, leaseMs: number): Promise<boolean>;
  add(context: WorkspaceContext, watch: ExperimentWatchClaim, addition: WatchAddition): Promise<boolean>;
  advance(context: WorkspaceContext, watch: ExperimentWatchClaim, cursor: string): Promise<void>;
}

export function validateExperimentWatchEvaluators(evaluators: readonly EvaluatorRef[]) {
  if (!evaluators.length || evaluators.some(ref => ref.version !== '1.0.0' ||
      ref.key !== trajectoryQuality && ref.key !== taskCompletion)) {
    throw experimentError('EXPERIMENT_WATCH_EVALUATOR_UNAVAILABLE', 'invalid-input', '持续评估需要轨迹质量或任务完成度评估器。');
  }
}

interface Dependencies {
  readonly records: ExperimentWatchRecords;
  readonly observation: Pick<ObservationService, 'freeze'> & {
    listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: boolean }):
      Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
  };
  readonly projection: ObservationExecutionProjection;
  readonly readFrozenSpans: (context: WorkspaceContext, artifact: ArtifactRef, traceId: string) => Promise<readonly ObservationSpan[]>;
  readonly judge: TrajectoryJudge;
  readonly reporter: ErrorReporter;
  readonly leaseMs: number;
}

export type ScoreExperimentWatchCase = (
  context: WorkspaceContext, evaluators: readonly EvaluatorRef[], item: ExperimentCase,
) => Promise<CaseResult[]>;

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

export function createExperimentWatch({ records, observation, projection, readFrozenSpans, judge, reporter, leaseMs }: Dependencies) {
  async function score(context: WorkspaceContext, refs: readonly EvaluatorRef[], item: ExperimentCase,
    source: TrajectoryJudgementInput): Promise<CaseResult[]> {
    validateExperimentWatchEvaluators(refs);
    const output = typeof item.output === 'string' ? item.output : JSON.stringify(item.output);
    const judgement = await evaluateNativeTrajectory(context, refs.map(ref => ref.key), {
      ...source,
      caseInput: item.input.slice(0, 4000) || source.caseInput,
      output: output?.slice(0, 6000) || source.output,
      expectedOutput: item.reference.slice(0, 6000) || undefined,
    }, judge);
    return refs.map(evaluator => {
      const value = evaluator.key === trajectoryQuality ? judgement.trajectoryScore : judgement.resultEvaluationScore;
      const base = { caseId: item.id, evaluator, traceId: item.traceId };
      return value === undefined || value === null ? { ...base, status: 'unscored', reason: 'TRAJECTORY_SCORE_UNAVAILABLE' } :
        { ...base, status: 'scored', score: value * 100, minimum: 0, maximum: 100, evidence: { ...judgement } };
    });
  }

  const scoreFrozenCase: ScoreExperimentWatchCase = async (context, refs, item) => {
    if (!item.artifact || !item.traceId) {
      throw experimentError('EXPERIMENT_TRACE_OUTPUT_MISSING', 'invalid-input', '持续评估用例缺少已固定的 Trace。');
    }
    const spans = await readFrozenSpans(context, item.artifact, item.traceId);
    const root = spans.find(span => !span.parentSpanId);
    return score(context, refs, item, summarizeTrajectoryEvidence({ spans, rootSpanId: root?.spanId }));
  };

  async function scan(context: WorkspaceContext, claim: ExperimentWatchClaim) {
    const { plan } = claim;
    if (plan.mode !== 'score_only' || !plan.watch) return;
    const page = await observation.listIndexedTraceDetails(context, { cursor: claim.cursor, limit: 50, ownReceiptsOnly: true });
    const seen = new Set(plan.evidence.map(item => item.traceId));
    for (const trace of page.items) {
      context.signal?.throwIfAborted();
      if (seen.has(trace.traceId) || trace.startedAt <= claim.enabledAt || trace.status !== 'success' || trace.indexing) continue;
      const root = projection.summarize(trace).find(row => !row.isSubagent);
      if (!root || !matchesExperimentTraceAgent(plan.watch, root.agentName, root.framework, root.platform)) continue;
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
        input: source.caseInput, output: (typeof output.value === 'string' ? output.value : JSON.stringify(output.value)).slice(0, 6000) };
      let results: readonly CaseResult[];
      try {
        results = await score(context, plan.evaluators, item, source);
      } catch (error) {
        context.signal?.throwIfAborted();
        const { response } = reporter.capture(error, { module: 'evaluation-experiment-watch', requestId: context.requestId, jobId: claim.id });
        results = plan.evaluators.map(evaluator => ({ caseId: id, evaluator, traceId: trace.traceId,
          status: 'unscored', reason: response.code, evidence: { errorId: response.error_id } }));
      }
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

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ExperimentService, FrozenExperimentPlan } from '../interfaces/experiment-service';
import type { ReplaySource } from '../interfaces/internal/workbench-native';
import type { NativeWorkbenchCase, TraceSkillReviewRecords } from '../interfaces/internal/workbench-native-records';
import type { WorkbenchAsset } from '../interfaces/workbench-evaluation-service';
import { isOrdinaryExperimentId } from '../validation/experiment-input';
import { workbenchError } from '../validation/workbench-evaluation-input';
import { resultKey } from './experiment-case-progress';
import { acceptsSkillVerdict, linkFindingTraces } from './optimization-source';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const traceSkillKey = ({ name, version }: WorkbenchAsset) => hash([name, version]);
const unavailable = () => workbenchError('SKILL_TRACE_SOURCE_UNAVAILABLE',
  'Choose a completed trace experiment with a non-passing verdict or a score below the maximum.', 'conflict');
const notReplayable = () => workbenchError('SKILL_TRACE_REPLAY_UNAVAILABLE',
  'Replay requires a unique single-turn input and a complete set of scores for every execution.', 'conflict');

// The Skill is the user's optimization target. It is not evidence of which Skill ran historically.
export function createTraceSkillReviews(options: {
  records?: TraceSkillReviewRecords;
  experiments: Pick<ExperimentService, 'report'>;
  readPlan(context: WorkspaceContext, id: string): Promise<FrozenExperimentPlan>;
}) {
  async function read(context: WorkspaceContext, id: string, asset: WorkbenchAsset) {
    if (!isOrdinaryExperimentId(id) || asset.sessionId || asset.version < 1) throw unavailable();
    const { experiment, results, job } = await options.experiments.report(context, id);
    if (experiment.id !== id || experiment.state !== 'completed' || experiment.plan.mode !== 'score_only' || experiment.plan.watch ||
        experiment.plan.comparison || experiment.optimization || experiment.skill) throw unavailable();
    const plan = await options.readPlan(context, id);
    if (plan.mode !== 'score_only' || plan.watch || plan.comparison) throw unavailable();
    const evidence = new Map(plan.evidence.map(item => [item.caseId, item]));
    const byCase = new Map<string, (typeof results[number])[]>();
    for (const result of results) {
      const scores = byCase.get(result.caseId) ?? [];
      scores.push(result);
      byCase.set(result.caseId, scores);
    }
    const traces = new Map<string, string>();
    // Preserve the score-only excerpt for the digest of historical Skill reviews.
    const failed = plan.cases.flatMap(row => {
      const selection = evidence.get(row.id);
      if (!selection || row.traceId !== selection.traceId) return [];
      const entries = byCase.get(row.id) ?? [];
      const scores = entries.flatMap(result => result.status === 'scored' &&
        Number.isFinite(result.score) && result.maximum > result.minimum
        ? [{ key: result.evaluator.key, score: result.humanScore ?? result.score, maximum: result.maximum }] : []);
      const belowMaximum = scores.some(result => result.score < result.maximum);
      if (belowMaximum || entries.some(result => result.status === 'scored' && !acceptsSkillVerdict(result))) {
        traces.set(row.id, selection.traceId);
      }
      if (!belowMaximum) return [];
      return [{ id: row.id, input: (row.recordedInput ?? row.input ?? '').slice(0, 1000),
        expected: (row.reference ?? '').slice(0, 1000), actual: JSON.stringify(row.output ?? '').slice(0, 1000), scores }];
    });
    if (!traces.size) throw unavailable();
    const key = traceSkillKey(asset);
    // A formal diagnosis pins the entire baseline independently of saved Skill reviews.
    const diagnosisDigest = hash(['diagnosis', id, key, plan, results]);
    return { id, name: experiment.name, key, diagnosisDigest, failed, traces, plan, evidence, results, job, reported: experiment.plan };
  }
  type Snapshot = Awaited<ReturnType<typeof read>>;

  async function historical(context: WorkspaceContext, source: Snapshot) {
    const { id, key, plan, failed, results, traces } = source;
    const [saved] = await options.records?.list(context, key, id) ?? [];
    // Old reviews used a diagnostic excerpt. Later ones also pinned passing cases and full inputs.
    const legacyDigest = hash([id, key, plan.evidence, plan.evaluators, failed]);
    const digest = saved?.digest === legacyDigest ? legacyDigest : hash([id, key, plan, results]);
    const findings = saved?.digest === digest ? linkFindingTraces(saved.experiment.review?.findings ?? [], traces) : [];
    return { digest, findings };
  }

  function baseline(context: WorkspaceContext, source: Snapshot): ReplaySource {
    const { plan, reported, results, evidence, job } = source;
    const { evaluators, customEvaluatorSnapshots, evaluatorSettings, evaluatorDefaults } = plan;
    if (!isDeepStrictEqual(reported.evaluators, evaluators) || !isDeepStrictEqual(reported.evidence, plan.evidence) ||
        !isDeepStrictEqual(reported.evaluatorDefaults, evaluatorDefaults) || !isDeepStrictEqual(reported.evaluatorSettings, evaluatorSettings) ||
        !isDeepStrictEqual(reported.dataset, plan.dataset) ||
        evidence.size !== plan.evidence.length || plan.cases.length !== evidence.size || !evaluators.length ||
        job && (job.state !== 'completed' || job.completedCases !== plan.cases.length || job.totalCases !== plan.cases.length ||
          Object.values(job.caseRetries ?? {}).some(retry => retry.state !== 'completed'))) throw notReplayable();
    const scores = new Map(results.map(result => [resultKey(result), result]));
    if (scores.size !== results.length || scores.size !== plan.cases.length * evaluators.length) throw notReplayable();
    const executions = new Set<string>();
    const cases = plan.cases.map((row): NativeWorkbenchCase => {
      const { id, input, recordedInput, reference, artifact, traceId, output, skillTrigger, ...evaluationInputs } = row;
      const selection = evidence.get(id);
      const prompt = recordedInput ?? input ?? '';
      if (!id || !selection || !traceId || traceId !== selection.traceId || !selection.revision || !selection.spanId ||
          artifact && artifact.projectId !== context.projectId || !prompt.trim() ||
          Array.isArray(row.conversation) && row.conversation.length > 1) throw notReplayable();
      const execution = JSON.stringify([traceId, selection.executionSpanId]);
      if (executions.has(execution)) throw notReplayable();
      executions.add(execution);
      const baseline = evaluators.map(evaluator => {
        const key = resultKey({ caseId: id, evaluator });
        const result = scores.get(key);
        if (result?.status !== 'scored' || result.traceId && result.traceId !== traceId ||
            !Number.isFinite(result.score) || !Number.isFinite(result.minimum) || !Number.isFinite(result.maximum) ||
            result.maximum <= result.minimum) throw notReplayable();
        const score = result.humanScore ?? result.score;
        if (!Number.isFinite(score) || score < result.minimum || score > result.maximum) throw notReplayable();
        scores.delete(key);
        return { ...result, score };
      });
      // Reuse the annotation, never a previous execution's trigger decision.
      const annotation = skillTrigger && {
        expected: skillTrigger.expected, skillName: skillTrigger.skillName, reason: skillTrigger.reason,
      };
      return { id, templateId: id, input: prompt, recordedInput, expectedOutput: reference ?? '', selection, artifact,
        output, state: 'completed', results: baseline,
        evaluationInputs: { ...evaluationInputs, ...(annotation && { skillTrigger: annotation }) } };
    });
    return { name: source.name, evaluators, customEvaluatorSnapshots, evaluatorSettings, evaluatorDefaults, cases };
  }
  return {
    async source(context: WorkspaceContext, id: string, asset: WorkbenchAsset) {
      const snapshot = await read(context, id, asset);
      const { digest, findings } = await historical(context, snapshot);
      if (!findings.length) throw unavailable();
      return { id, name: snapshot.name, digest, findings, skill: asset.name, version: asset.version, traceSource: 'existing' as const };
    },
    async diagnosisSource(context: WorkspaceContext, id: string, asset: WorkbenchAsset) {
      const source = await read(context, id, asset);
      baseline(context, source);
      return { id, name: source.name, digest: source.diagnosisDigest, skill: asset.name, version: asset.version,
        traceSource: 'existing' as const, failedCases: source.traces };
    },
    async replay(context: WorkspaceContext, id: string, asset: WorkbenchAsset, digest: string): Promise<ReplaySource> {
      const source = await read(context, id, asset);
      if (digest !== source.diagnosisDigest) {
        const saved = await historical(context, source);
        if (!saved.findings.length || saved.digest !== digest) throw unavailable();
      }
      return baseline(context, source);
    },
  };
}

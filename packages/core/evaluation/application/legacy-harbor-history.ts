import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { BenchmarkCaseResult, BenchmarkManifest } from '../interfaces/benchmark-service';
import type { DatasetValue } from '../interfaces/dataset-service';
import type { CaseResult } from '../interfaces/experiment-service';
import type { EvaluatorRef } from '../interfaces/evaluation-service';
import { harborTaskSnapshot, harborTrialArtifactName } from '../interfaces/harbor-benchmark';
import { benchmarkFingerprint } from './benchmark';
import type { NativeBenchmarkCase, NativeBenchmarkExperiment, NativeBenchmarkRecords, SavedBenchmarkArtifact } from '../interfaces/internal/benchmark-native-records';
import type { SavedScore, StoredComment } from '../interfaces/internal/experiment-feedback';
import type { PinnedTrajectoryEvaluator } from '../interfaces/internal/trajectory-custom-evaluators';
import { harborAdditionalResultId } from './harbor-feedback';

type LegacyComment = Omit<StoredComment, 'scope'> & { caseId?: string; resultId?: string };

export interface LegacyHarborCase {
  id: string;
  input: string;
  taskId: string;
  datasetVersion: string;
  runId?: string;
  traceId?: string;
  score?: number;
  summary?: string;
  verdict?: string;
  nativeMetrics?: DatasetValue;
  primaryMetric?: BenchmarkCaseResult['primaryMetric'];
  metricDefinitions?: DatasetValue;
  officialResultId?: string;
  officialCompleted?: boolean;
  officialReview?: SavedScore;
  additional?: { slotId: string; result: CaseResult; review?: SavedScore }[];
  runState?: string;
  evaluationId?: string;
  failure?: { code: string; message: string | null };
  submissions?: SavedBenchmarkArtifact[];
  evidence?: SavedBenchmarkArtifact[];
}

export interface LegacyHarborExperiment {
  id: string;
  name: string;
  createdAt: string;
  state: string;
  runId?: string;
  datasetId: string;
  datasetName: string;
  hub?: string;
  benchmarkKey?: string;
  clientId: string;
  platform: string;
  agent: string;
  agentLabel?: string;
  model: string;
  timeoutSeconds: number;
  concurrency: number;
  evaluators?: readonly EvaluatorRef[];
  customEvaluatorSnapshots?: unknown;
  comments?: readonly LegacyComment[];
  cases: LegacyHarborCase[];
}

const isId = (value: string) => /^[A-Za-z0-9_-]{1,128}$/.test(value);
const frozenTraceId = (value?: string) => /^(?:jiuwen-)?([a-f0-9]{32})$/.exec(value ?? '')?.[1] ?? null;
const asRecord = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;

function pinLegacyEvaluator(ref: EvaluatorRef, snapshot: unknown): PinnedTrajectoryEvaluator | undefined {
  const value = asRecord(snapshot);
  const cards = value?.schemaVersion === 1 ? asRecord(value.cards) : undefined;
  const card = cards && Object.hasOwn(cards, ref.key) ? asRecord(cards[ref.key]) : undefined;
  const config = asRecord(card?.llmConfig);
  if (!card || card.id !== ref.key || card.evaluatorType !== 'LLM' || typeof card.name !== 'string' || !card.name.trim() ||
      !config || typeof config.systemPrompt !== 'string' || !config.systemPrompt.trim() ||
      (config.userPrompt !== undefined && typeof config.userPrompt !== 'string') ||
      (config.model !== undefined && typeof config.model !== 'string') ||
      /\{\{\s*reference_output\s*\}\}/u.test(config.systemPrompt + '\n' + (config.userPrompt ?? ''))) return;
  // A legacy Skill binding normally has only a hash. Require rubric content before claiming replay parity.
  const skills: NonNullable<PinnedTrajectoryEvaluator['skills']>[number][] = [];
  if (config.skills !== undefined) {
    if (!Array.isArray(config.skills)) return;
    for (const item of config.skills) {
      const skill = asRecord(item);
      if (typeof skill?.name !== 'string' || typeof skill.rubric !== 'string' || !skill.rubric.trim()) return;
      skills.push({ name: skill.name, rubric: skill.rubric });
    }
  }
  const criteria: NonNullable<PinnedTrajectoryEvaluator['criteria']>[number][] = [];
  if (card.pointsDef !== undefined) {
    if (!Array.isArray(card.pointsDef)) return;
    for (const item of card.pointsDef) {
      const point = asRecord(item);
      if (typeof point?.label !== 'string' || !point.label.trim() ||
          (point.note !== undefined && typeof point.note !== 'string')) return;
      criteria.push({ label: point.label.trim(), ...(point.note && { note: point.note }) });
    }
  }
  return { id: ref.key, version: ref.version, name: card.name, systemPrompt: config.systemPrompt,
    userPrompt: config.userPrompt, model: config.model?.trim() || undefined, criteria, skills };
}

export function legacyId(prefix: string, ...parts: string[]) {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
  return prefix + hash.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

export async function migrateLegacyHarborExperiment(context: WorkspaceContext,
  records: Pick<NativeBenchmarkRecords, 'create' | 'getExperiment' | 'changeExperiment'> | undefined,
  source: LegacyHarborExperiment, snapshots: unknown[]) {
  if (!/^bexp_[a-f0-9]{32}$/.test(source.id) || !isId(source.datasetId) || !source.cases.length ||
    source.cases.length !== snapshots.length || source.cases.length !== new Set(source.cases.map(item => item.id)).size ||
    !source.cases.every(item => isId(item.id)) || !Number.isFinite(Date.parse(source.createdAt))) {
    throw new Error('Invalid legacy Harbor experiment: ' + source.id);
  }
  const manifest: BenchmarkManifest = {
    id: source.datasetId, name: source.datasetName, revision: '1', createdAt: source.createdAt,
    adapterKey: 'harbor', evaluatorKey: 'harbor', requiredArtifacts: [harborTrialArtifactName],
    cases: source.cases.map((item, index) => {
      const snapshot = harborTaskSnapshot(snapshots[index] as DatasetValue);
      return { id: item.id, input: item.input, externalCaseId: item.taskId, executionPayload: null,
        evaluationPayload: snapshot || item.metricDefinitions ? { ...snapshot, ...(source.hub && { hub: source.hub }),
          ...(source.benchmarkKey && { benchmarkKey: source.benchmarkKey }), ...(item.metricDefinitions && { metricDefinitions: item.metricDefinitions }) } : null };
    }),
  };
  const platform = source.platform === 'jiuwenswarm' ? 'openjiuwen' : source.platform;
  const agent = platform === 'openjiuwen' ? (/^jiuwen-ee-|enterprise/.test(source.agent) ? 'jiuwenswarm-enterprise' : 'jiuwenswarm')
    : platform === 'opencode' || platform === 'xiaoo' ? platform : source.agent;
  const missingEvaluators: EvaluatorRef[] = [];
  const pinned: PinnedTrajectoryEvaluator[] = [];
  let pinnedBytes = 2;
  for (const ref of source.evaluators ?? []) {
    if (!ref.key.startsWith('custom-')) continue;
    const definition = pinLegacyEvaluator(ref, source.customEvaluatorSnapshots);
    const bytes = definition ? Buffer.byteLength(JSON.stringify(definition)) + 1 : 0;
    if (!definition || pinnedBytes + bytes > 1024 * 1024) missingEvaluators.push(ref);
    else { pinned.push(definition); pinnedBytes += bytes; }
  }
  const row: NativeBenchmarkExperiment = {
    manifest, runId: source.runId, cancelled: source.state === 'cancelled', legacyHistoryVersion: 2,
    ...(pinned.length && { pinnedAdditionalEvaluators: pinned }),
    experiment: { id: source.id, name: source.name, createdAt: source.createdAt, state: 'draft', plan: {
      mode: 'benchmark', dataset: { id: manifest.id, revision: manifest.revision, digest: benchmarkFingerprint(manifest) },
      adapterKey: 'harbor', evaluatorKey: 'harbor', caseIds: manifest.cases.map(item => item.id),
      ...(source.agentLabel && { agentLabel: source.agentLabel }),
      clientId: source.clientId, platform, agent, model: source.model, timeoutSeconds: source.timeoutSeconds, concurrency: source.concurrency,
      ...(source.evaluators?.length && { additionalEvaluators: [...source.evaluators] }),
    } },
  };
  const resultIds = new Map<string, string>();
  const scores: Record<string, SavedScore> = {};
  const cases: NativeBenchmarkCase[] = source.runId ? source.cases.map(item => {
    const score = typeof item.score === 'number' && Number.isFinite(item.score) && item.score >= 0 && item.score <= 100 ? item.score : null;
    const outcome = item.verdict === 'pass' || item.verdict === 'warn' || item.verdict === 'fail' || item.verdict === 'unknown' ? item.verdict : null;
    const cancelled = row.cancelled || item.runState === 'cancelled';
    const completed = score !== null || item.officialCompleted;
    const runId = legacyId('br-', source.id, item.id, item.runId ?? '');
    const evaluation = item.evaluationId ?? (item.officialCompleted ? item.officialResultId : undefined);
    const evaluationId = evaluation ? legacyId('be-', source.id, item.id, evaluation) : undefined;
    if (evaluationId && item.officialResultId) resultIds.set(item.officialResultId, evaluationId);
    if (evaluationId && item.officialReview) scores[evaluationId] = item.officialReview;
    const additional = (item.additional ?? []).map(({ slotId, result, review }) => {
      const resultId = harborAdditionalResultId(runId, result.evaluator);
      resultIds.set(slotId, resultId);
      if (review) scores[resultId] = review;
      return result;
    });
    return { result: {
      caseId: item.id, externalCaseId: item.taskId, score, outcome, summary: item.summary ?? null,
      ...(item.metricDefinitions && { metricDefinitions: item.metricDefinitions }),
      runStatus: completed ? 'evaluated' : cancelled ? 'cancelled' : evaluation ? 'evaluation_failed' : 'execution_failed',
      primaryMetric: item.primaryMetric ?? null, nativeMetrics: item.nativeMetrics ?? null, execution: {
        runId,
        submissionSource: 'legacy', traceId: frozenTraceId(item.traceId),
      }, submissions: item.submissions?.map(item => item.descriptor) ?? [],
      evaluation: evaluationId ? { evaluationId, status: completed ? 'completed' : 'failed' } : null,
      evidenceArtifacts: item.evidence?.map(item => item.descriptor) ?? [], failure: item.failure ?? (completed || cancelled ? null :
        { code: 'HARBOR_LEGACY_RUN_INCOMPLETE', message: 'No completed score was retained for the legacy Case.' }),
    }, executionArtifacts: item.submissions ?? [], evaluationArtifacts: item.evidence ?? [], availableAt: Date.parse(source.createdAt),
      ...(additional.length && { additionalEvaluation: { state: 'completed', traceDeadline: 0, results: additional } }) };
  }) : [];
  const caseIds = new Set(row.experiment.plan.caseIds);
  const comments: StoredComment[] = (source.comments ?? []).flatMap(({ caseId, resultId, ...comment }) => {
    if (caseId && !caseIds.has(caseId)) return [];
    const id = resultId ? resultIds.get(resultId) : undefined;
    if (resultId && !id) return [];
    return [{ ...comment, scope: id ? { kind: 'result', id } : caseId ? { kind: 'case', id: caseId } : { kind: 'experiment' } }];
  });
  if (comments.length || Object.keys(scores).length) row.feedback = { comments, scores };
  function backfillEvaluators(current: NativeBenchmarkExperiment) {
    const refs = current.experiment.plan.additionalEvaluators ?? [];
    const saved = [...current.pinnedAdditionalEvaluators ?? []];
    for (const definition of pinned) {
      if (refs.some(ref => ref.key === definition.id && ref.version === definition.version) &&
          !saved.some(other => other.id === definition.id && other.version === definition.version) &&
          Buffer.byteLength(JSON.stringify([...saved, definition])) <= 1024 * 1024) saved.push(definition);
    }
    if (saved.length) current.pinnedAdditionalEvaluators = saved;
  }
  if (records) {
    const prior = await records.getExperiment(context, source.id).catch(error => {
      if (!(error instanceof ApplicationError) || error.definition.code !== 'BENCHMARK_NOT_FOUND') throw error;
    });
    if (!prior) await records.create(context, row, 'legacy-harbor:' + source.id, benchmarkFingerprint([row, cases]), cases);
    else if (prior.legacyHistoryVersion && !prior.deletedAt &&
        (pinned.length || !prior.experiment.plan.agentLabel && source.agentLabel)) {
      await records.changeExperiment(context, source.id, current => {
        if (!current.deletedAt) {
          current.experiment.plan.agentLabel ??= source.agentLabel;
          backfillEvaluators(current);
        }
        return { value: undefined };
      });
    } else if (!prior.legacyHistoryVersion) await records.changeExperiment(context, source.id, (current, currentCases) => {
      if (current.legacyHistoryVersion || current.deletedAt || current.runId !== row.runId) return { value: undefined };
      const imported = new Map(cases.map(item => [item.result.execution.runId, item]));
      const activeIds = new Set(current.experiment.plan.caseIds);
      const retainedResults = new Set<string>();
      for (const item of currentCases) {
        const historical = imported.get(item.result.execution.runId);
        if (!historical || item.superseded || item.result.execution.submissionSource !== 'legacy') continue;
        const { primaryMetric, nativeMetrics, evaluation, runStatus, failure } = historical.result;
        item.result.primaryMetric ??= primaryMetric;
        item.result.nativeMetrics ??= nativeMetrics;
        item.result.metricDefinitions ??= historical.result.metricDefinitions;
        item.result.evaluation ??= evaluation;
        if (item.result.runStatus !== 'evaluated' && runStatus === 'evaluated') {
          item.result.runStatus = runStatus;
          item.result.failure = failure;
        }
        item.additionalEvaluation ??= historical.additionalEvaluation;
        if (item.result.evaluation) retainedResults.add(item.result.evaluation.evaluationId);
        for (const result of item.additionalEvaluation?.results ?? []) {
          retainedResults.add(harborAdditionalResultId(item.result.execution.runId, result.evaluator));
        }
      }
      if (source.agentLabel) current.experiment.plan.agentLabel ??= source.agentLabel;
      current.experiment.plan.additionalEvaluators ??= row.experiment.plan.additionalEvaluators;
      backfillEvaluators(current);
      if (row.feedback) {
        const feedback = current.feedback ??= { comments: [], scores: {} };
        const known = new Set(feedback.comments.map(comment => comment.id));
        feedback.comments.push(...comments.filter(comment => !known.has(comment.id) && (comment.scope.kind === 'experiment' ||
          (comment.scope.kind === 'case' ? activeIds : retainedResults).has(comment.scope.id))));
        for (const [id, score] of Object.entries(scores)) if (retainedResults.has(id)) feedback.scores[id] ??= score;
      }
      current.legacyHistoryVersion = 2;
      return { value: undefined };
    });
  }
  return { experimentId: source.id, cases: manifest.cases.length,
    missingSnapshots: manifest.cases.filter(item => !harborTaskSnapshot(item.evaluationPayload)).length,
    missingEvaluators };
}

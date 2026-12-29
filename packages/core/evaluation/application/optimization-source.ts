import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { isDeviceSkillExecution } from '../../foundation/device-protocol/evaluation-execution';
import type { TraceReplayOptions } from '../interfaces/internal/workbench-native';
import { createTraceReplay } from './trace-skill-replay';
import type { EvaluatorRef, EvaluatorResult } from '../interfaces/evaluation-service';
import type { OptimizationRound } from '../interfaces/experiment-service';
import type { NativeWorkbenchCase, NativeWorkbenchExperiment, WorkbenchRecords } from '../interfaces/internal/workbench-native-records';
import type { ExperimentFinding, WorkbenchExperiment } from '../interfaces/workbench-evaluation-service';
import { workbenchError } from '../validation/workbench-evaluation-input';
import { resultKey } from './experiment-case-progress';

const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = () => workbenchError('SKILL_EXPERIMENT_UNAVAILABLE', 'Choose a completed experiment with all scores for this Skill version.', 'conflict');

export const workbenchResultId = (caseId: string, ref: EvaluatorRef) => fingerprint([caseId, ref]);

function scored(record: NativeWorkbenchExperiment) {
  return record.runId && !record.deleted && !record.cancelled && !record.watch && record.cases.length &&
    new Set(record.cases.map(item => item.id)).size === record.cases.length && record.evaluators.length &&
    record.cases.every(item => item.state === 'completed' && item.results.length === record.evaluators.length &&
      record.evaluators.every(ref => item.results.some(result =>
        result.evaluator.key === ref.key && result.evaluator.version === ref.version && result.caseId === item.id &&
        result.status === 'scored' && Number.isFinite(result.score) && result.maximum > result.minimum)));
}

// Only the evaluator's overall verdict applies. Rubric points can have their own, unrelated judgments.
export function acceptsSkillVerdict(result: EvaluatorResult) {
  const verdict = result.evidence?.verdict;
  return verdict === undefined || verdict === 'pass';
}

function rating(result: EvaluatorResult, scoreThreshold: number) {
  if (result.status !== 'scored' || !Number.isFinite(result.minimum) || !Number.isFinite(result.maximum) ||
      result.score < result.minimum || result.score > result.maximum) throw invalid();
  const fraction = (result.score - result.minimum) / (result.maximum - result.minimum);
  const high = fraction >= scoreThreshold / 100;
  return { fraction, high, verdict: result.evidence?.verdict, passed: high && acceptsSkillVerdict(result) };
}

// Previously submitted workflows used full marks, without looking at explicit verdicts.
type ComparisonCase = Pick<NativeWorkbenchCase, 'id' | 'input' | 'expectedOutput' | 'output' | 'results'>;
function fullMarks(item: ComparisonCase) {
  return item.results.every(result => result.status === 'scored' && result.score >= result.maximum);
}

function failedCaseTraces(record: NativeWorkbenchExperiment) {
  // The optimization strategy is chosen after diagnosis. Keep all potentially improvable cases eligible.
  return new Map(record.cases.filter(item => !fullMarks(item) || item.results.some(result => !acceptsSkillVerdict(result)))
    .map(item => [item.id, item.selection?.traceId ?? item.runtimeTraceId]));
}

// Trace delivery can finish after diagnosis. Always use the case's current link, including for old reviews.
export function linkFindingTraces(points: readonly ExperimentFinding[], cases: ReadonlyMap<string, string | undefined>) {
  return points.map(({ traceIds: _previous, ...point }): ExperimentFinding => {
    const traceIds = [...new Set(point.caseIds.map(id => cases.get(id)).filter((id): id is string => !!id))];
    return traceIds.length ? { ...point, traceIds } : point;
  });
}

export function optimizationSource(record: NativeWorkbenchExperiment): WorkbenchExperiment['review'] {
  if (record.draft.disableSkill || record.draft.preset === 'skill-ab' || record.optimization || record.replayedDraft ||
      record.asset.sessionId || !record.asset.version || (record.draft.traceSource === 'generate' && !(record.runtime || record.trigger)) || !scored(record)) return;
  const failed = failedCaseTraces(record);
  const findings = linkFindingTraces(record.findings?.filter(point => point.caseIds.every(id => failed.has(id))) ?? [], failed);
  const device = record.runtime?.deviceSelection;
  return { failed: failed.size, findings, agent: device?.agent ?? record.runtime?.key, host: device?.clientId,
    model: 'model' in record.draft ? record.draft.model : undefined, evaluators: record.evaluators.map(ref => ref.key) };
}

function compareRatings(before: ComparisonCase, after: ComparisonCase, scoreThreshold: number) {
  const baseline = new Map(before.results.map(result => [resultKey(result), rating(result, scoreThreshold)]));
  return after.results.map(result => {
    const initial = baseline.get(resultKey(result));
    if (!initial) throw invalid();
    const current = rating(result, scoreThreshold);
    const lostScore = initial.high && current.fraction < initial.fraction;
    // A judge that issued a verdict in the source cannot switch to score-only on replay.
    const passed = current.passed && (initial.verdict === undefined || current.verdict === 'pass');
    const lostVerdict = initial.verdict === 'pass' && current.verdict !== 'pass';
    return { key: result.evaluator.key, version: result.evaluator.version,
      initial: initial.fraction * 100, score: current.fraction * 100,
      initialVerdict: initial.verdict, verdict: current.verdict, initialPassed: initial.passed, passed,
      protectedDrop: lostScore || lostVerdict || initial.passed && !passed };
  });
}

export function replaySkillExperiment(record: NativeWorkbenchExperiment, files: Readonly<Record<string, string>>,
  optimization: OptimizationRound): NativeWorkbenchExperiment {
  if (record.draft.traceSource !== 'generate' || !optimizationSource(record)?.failed || optimization.sourceExperimentId !== record.id ||
      !isDeviceSkillExecution({ skill: { name: record.asset.name, version: record.asset.version, files } })) throw invalid();
  const id = 'wb-native-exp-' + randomUUID();
  const label = 'v' + record.asset.version + '.' + optimization.round + ' · #' + optimization.taskId.slice(-8);
  const description = /^description:\s*(.+)$/m.exec(files['SKILL.md'])?.[1]?.trim() ?? files['SKILL.md'].trim().slice(0, 4000);
  return {
    ...record, id, optimization, runId: id, name: record.name.slice(0, 82) + ' · ' + label, createdAt: new Date().toISOString(),
    findings: undefined,
    ...(record.runtime && { runtime: { ...record.runtime, files } }),
    ...(record.trigger && { trigger: { ...record.trigger, description } }),
    cases: record.cases.map(({ id, templateId, input, expectedOutput, evaluationInputs }) =>
      ({ id, templateId, input, expectedOutput, ...(evaluationInputs && { evaluationInputs }), state: 'pending', results: [] })),
  };
}

function reviewSkillRuns(source: NativeWorkbenchExperiment, current: NativeWorkbenchExperiment,
  scoreThreshold?: number, protect = true) {
  if (!scored(source) || !scored(current) || current.optimization?.sourceExperimentId !== source.id ||
      source.traceReplay?.digest !== current.traceReplay?.digest || source.cases.length !== current.cases.length || !source.dataset || source.dataset.digest !== current.dataset?.digest ||
      fingerprint(source.evaluators) !== fingerprint(current.evaluators)) throw invalid();
  return compareVerifiedCases(source, current, scoreThreshold, protect);
}

type ComparisonRun = { id: string; cases: readonly ComparisonCase[] };

/** Callers first validate the complete case set, matching evaluators and execution environment. */
export function compareVerifiedCases(source: ComparisonRun, current: ComparisonRun, scoreThreshold?: number, protect = true) {
  const byId = new Map(source.cases.map(item => [item.id, item]));
  const failedCaseIds: string[] = [];
  const protectedCaseIds: string[] = [];
  const failed: unknown[] = [];
  let initial = 0, improved = 0, regressed = 0;
  for (const after of current.cases) {
    const row = byId.get(after.id);
    if (!row || row.input !== after.input || row.expectedOutput !== after.expectedOutput) throw invalid();
    const ratings = scoreThreshold === undefined ? undefined : compareRatings(row, after, scoreThreshold);
    const ok = ratings?.every(item => item.passed) ?? fullMarks(after);
    if (ratings?.every(item => item.initialPassed) ?? fullMarks(row)) {
      initial++;
      if (!ok) regressed++;
    } else if (ok) improved++;
    if (!ok) failedCaseIds.push(after.id);
    const drop = ratings?.some(item => item.protectedDrop);
    if (drop) protectedCaseIds.push(after.id);
    if (failed.length < 8 && (!ok || protect && drop)) {
      failed.push({ id: after.id, input: after.input.slice(0, 1000), expected: after.expectedOutput.slice(0, 1000),
        actual: JSON.stringify(after.output ?? '').slice(0, 1000),
        ...(ratings && { scoreThreshold }),
        scores: ratings ?? after.results.map(result => ({ key: result.evaluator.key, score: result.score })) });
    }
  }
  return { score: { sourceExperimentId: source.id, experimentId: current.id, total: source.cases.length, initial,
    passed: initial + improved - regressed, improved, regressed, failedCaseIds,
    ...(scoreThreshold !== undefined && { protectedDrops: protectedCaseIds.length, protectedCaseIds }) }, failed };
}

export function compareSkillRuns(source: NativeWorkbenchExperiment, current: NativeWorkbenchExperiment, scoreThreshold?: number) {
  return reviewSkillRuns(source, current, scoreThreshold).score;
}

export function createSourceReplay(records: WorkbenchRecords, options?: TraceReplayOptions) {
  async function read(context: WorkspaceContext, id: string) {
    const record = await records.getExperiment(context, id);
    const review = optimizationSource(record);
    if (!review?.failed) throw invalid();
    const { asset, dataset, evaluators, cases, trigger, runtime, customEvaluatorSnapshots } = record;
    const digest = fingerprint({ asset, dataset, evaluators, cases, trigger, runtime, customEvaluatorSnapshots });
    return { record, digest, findings: review.findings };
  }

  const traces = createTraceReplay(options, read);
  return {
    validateTarget: traces.validateTarget,
    async diagnosisSource(context: WorkspaceContext, id: string) {
      const { record, digest } = await read(context, id);
      if (record.id !== id || (record.draft.traceSource === 'generate' && !record.dataset) ||
          (record.draft.traceSource === 'existing' && record.cases.some(row => !row.selection || !(row.recordedInput ?? row.input).trim()))) {
        throw invalid();
      }
      return { id, name: record.name, digest, skill: record.asset.name, version: record.asset.version,
        traceSource: record.draft.traceSource, failedCases: failedCaseTraces(record),
        ...(record.runtime && 'files' in record.runtime && { skillFiles: record.runtime.files }) };
    },
    async source(context: WorkspaceContext, id: string) {
      const { record, digest, findings } = await read(context, id);
      return { id, name: record.name, digest, findings, skill: record.asset.name, version: record.asset.version,
        traceSource: record.draft.traceSource };
    },
    async start(context: WorkspaceContext, optimization: OptimizationRound, digest: string, files: Readonly<Record<string, string>>,
      attempt?: string, replay?: Parameters<typeof traces.prepare>[4]) {
      const { record, digest: current } = replay
        ? { record: await traces.prepare(context, optimization, digest, files, replay), digest }
        : await read(context, optimization.sourceExperimentId);
      if (current !== digest || record.draft.traceSource !== 'generate') throw invalid();
      const operation = { key: fingerprint(['source-verification', optimization.taskId, optimization.round, record.id, ...(attempt ? [attempt] : [])]),
        digest: fingerprint([current, files, ...(replay ? [replay.target, record.traceReplay?.digest] : [])]) };
      const result = await records.createExperiment(context, replaySkillExperiment(record, files, optimization), operation);
      return result.id;
    },
    async result(context: WorkspaceContext, id: string, sourceId: string, digest: string, active: () => Promise<void>,
      scoreThreshold?: number, protect?: boolean) {
      for (;;) {
        context.signal?.throwIfAborted();
        await active();
        const run = await records.getExperiment(context, id);
        if (run.cancelled || run.optimization?.sourceExperimentId !== sourceId) throw invalid();
        if (run.cases.every(item => item.state !== 'pending')) {
          const failure = run.cases.find(item => item.state === 'failed' && item.failure)?.failure;
          if (failure) throw workbenchError(failure.code, failure.message || 'Skill verification could not run.', 'upstream-failure');
          const { record: original, digest: current } = run.traceReplay
            ? { record: await traces.baseline(context, run.optimization, run.asset, digest, run.dataset), digest }
            : await read(context, sourceId);
          if (current !== digest) throw invalid();
          return reviewSkillRuns(original, run, scoreThreshold, protect);
        }
        await wait(750, undefined, { signal: context.signal });
      }
    },
    async cancel(context: WorkspaceContext, id: string, taskId: string) {
      await records.changeExperiment(context, id, undefined, record => {
        if (record.optimization?.taskId !== taskId || !record.cases.some(row => row.state === 'pending')) {
          return { experiment: record, result: undefined };
        }
        return { experiment: { ...record, cancelled: true, cases: record.cases.map(item =>
          item.state === 'pending' ? { ...item, state: 'cancelled' as const } : item) }, result: undefined };
      });
    },
  };
}

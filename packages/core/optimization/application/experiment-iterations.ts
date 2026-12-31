import type { ExperimentOptimization, SourceFinding, VerificationRound, VerificationSettings } from '../interfaces/skill-optimization-service';
import { invalid } from '../validation/skill-workspace-input';

type PointSource = Pick<SourceFinding, 'experimentId' | 'diagnosisId' | 'traceSource'>;

// Only validated diagnosis links carry the replay mode. Old provenance links remain read-only.
export function isVerificationPoint<T extends PointSource>(point: T): point is T & { experimentId: string } {
  return !!point.experimentId && (point.diagnosisId === undefined || !!point.traceSource);
}

export function selectSources(points: readonly PointSource[], selected: string[]) {
  const allowed = new Set(points.filter(isVerificationPoint).map(item => item.experimentId));
  if (!selected.length || selected.length > 30 || selected.length !== allowed.size ||
      new Set(selected).size !== selected.length || selected.some(id => !allowed.has(id))) throw invalid('sources');
  return selected;
}

export function evaluateRound(settings: VerificationSettings, previous: VerificationRound[],
  experiments: VerificationRound['experiments'], summary: string,
  required: readonly Pick<SourceFinding, 'experimentId' | 'caseIds'>[] = []) {
  const sources = new Set(experiments.map(item => item.sourceExperimentId));
  if (sources.size !== experiments.length || sources.size !== settings.sources.length ||
      settings.sources.some(item => !sources.has(item))) throw invalid('incomplete experiments');
  const current: VerificationRound = { experiments, summary, round: previous.length + 1, total: 0, initial: 0, passed: 0,
    improved: 0, regressed: 0 };
  if (settings.scoreThreshold !== undefined) current.protectedDrops = 0;
  for (const score of experiments) {
    current.total += score.total;
    current.initial += score.initial;
    current.passed += score.passed;
    current.improved += score.improved;
    current.regressed += score.regressed;
    if (current.protectedDrops !== undefined) {
      if (score.protectedDrops === undefined || !Number.isSafeInteger(score.protectedDrops) ||
          score.protectedDrops < 0 || score.protectedDrops > score.total) throw invalid('protectedDrops');
      current.protectedDrops += score.protectedDrops;
    }
  }
  const eligible = [...previous, current].filter(item =>
    item.passed > item.initial && (!settings.protect || (!item.regressed && !item.protectedDrops)) &&
    required.every(point => {
      const score = item.experiments.find(run => run.sourceExperimentId === point.experimentId);
      return score?.failedCaseIds && point.caseIds.every(id => !score.failedCaseIds!.includes(id));
    }));
  const best = eligible.sort((a, b) => b.passed - a.passed || a.round - b.round)[0];
  let stop: ExperimentOptimization['stop'];
  if (settings.maxRounds === 1) stop = 'limit';
  else if (best && (best.passed === best.total || settings.early && best.passed * 100 >= settings.goal * best.total)) stop = 'goal';
  else if (current.round >= settings.maxRounds) stop = 'limit';
  else if (settings.patience && current.round - (best?.round ?? 0) >= settings.patience) stop = 'stalled';
  return { current, bestRound: best?.round, stop };
}

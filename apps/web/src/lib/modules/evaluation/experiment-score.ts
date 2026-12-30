import { teamPointLink } from './evaluation-scoring-evidence';
export { teamCheckList, validateTeamChecks } from '../../../../../../packages/core/evaluation/interfaces/evaluation-service';
import { availableTeams, isEnterpriseEvaluationAgent, matchesTeamAsset, type TeamAsset, type TeamCatalogSync, type TeamQuota } from '../../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { EvaluatorDescriptor, EvaluatorRef, Experiment, ExperimentResult, ExperimentReport, ExperimentDraft } from '../../api/modules/evaluation/evaluation';

export { availableTeams };

export function experimentTeamCapacity(quota: TeamQuota | undefined, caseCount: number, now?: number) {
  const seats = availableTeams(quota, now);
  // We need at least one slot even before the dataset is chosen. Each selected case keeps its own team.
  const required = caseCount > 0 ? caseCount : undefined;
  const shortage = seats === undefined ? 0 : Math.max(0, (required ?? 1) - seats);
  return { seats, required, shortage };
}

export function teamAssetHint(agent: string, device: { agent: string } | undefined, count: number, failed: boolean, loading: boolean,
  sync?: TeamCatalogSync[TeamAsset['kind']]) {
  if (failed) return 'team.devicesFailed';
  if (loading) return 'team.loadingDevices';
  if (!isEnterpriseEvaluationAgent(device?.agent ?? agent)) return 'team.enterpriseRequired';
  if (!device) return 'team.deviceRequired';
  if (sync?.state === 'failed') return 'team.syncFailed';
  if (sync?.total && !count) return 'team.syncFailed';
  if (sync?.state === 'cached') return count ? 'team.cached' : 'team.syncFailed';
  if (sync?.state === 'ready' && !count) return 'team.catalogEmpty';
  return count ? 'team.hint' : 'team.unavailable';
}

export function isTrajectoryEvaluator(ref: ExperimentResult['evaluator'], descriptors: readonly EvaluatorDescriptor[]) {
  return ref.key !== 'skill-trigger-analyzer' && descriptors.some(item => item.key === ref.key &&
    item.version === ref.version && item.required.includes('trajectory'));
}

export function isTrajectoryExperimentScore(result: ExperimentResult, descriptors: readonly EvaluatorDescriptor[] = []): boolean {
  const category = result.evidence?.evaluatorCategory;
  if (category === 'traj' || category === 'res') return category === 'traj';
  return isTrajectoryEvaluator(result.evaluator, descriptors);
}

export function automatedExperimentScore({ score, minimum, maximum }: Extract<ExperimentResult, { status: 'scored' }>): number | undefined {
  const range = maximum - minimum;
  if (!Number.isFinite(score) || !Number.isFinite(range) || range <= 0 || score < minimum || score > maximum) return undefined;
  return (score - minimum) * 100 / range;
}

export function effectiveExperimentScore(result: ExperimentResult): number | undefined {
  if (result.status !== 'scored') return undefined;
  return result.humanScore ?? automatedExperimentScore(result);
}

export function experimentScoreValues(results: readonly ExperimentResult[]): number[] {
  return results.map(effectiveExperimentScore).filter((score): score is number => score !== undefined);
}

export function averageExperimentScore(results: readonly ExperimentResult[]): number | undefined {
  const scores = experimentScoreValues(results);
  return scores.length ? scores.reduce((total, score) => total + score, 0) / scores.length : undefined;
}

export function teamComparisonIds(value: string, baseId: string, repeats = 1) {
  if (![1, 2, 3].includes(repeats) || value.length > 700 * repeats) return;
  const ids = [...new Set(value.trim().split(/[,，\s]+/))];
  if ((ids.length + 1) % repeats || ids.length + 1 < 2 * repeats || ids.length + 1 > 7 * repeats ||
      repeats > 1 && ids.length !== value.trim().split(/[,，\s]+/).length || ids.some(id => !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || id === baseId)) return;
  return ids;
}

/** Compare recorded team runs without treating an unknown or missing score as zero. */
export function compareTeamReports(base: ExperimentReport, candidate: ExperimentReport) {
  function config(report: ExperimentReport) {
    const { plan, state } = report.experiment;
    if (state !== 'completed' || plan.mode !== 'device_execute_then_score' || !plan.collaboration ||
      !report.job?.totalCases || report.job.totalCases !== report.job.completedCases || report.traceLinksPending) return;
    const { clientId, platform, agent, model } = plan.deviceSelection;
    return JSON.stringify([plan.executionTarget, plan.dataset.id, plan.dataset.revision, plan.dataset.digest, clientId, platform, agent, model,
      plan.collaboration.assetRef.kind, plan.agentVersion?.digest, plan.concurrency, plan.agentTimeoutSeconds,
      plan.evaluators.map(e => [e.key, e.version]), plan.evaluatorDefaults, plan.evaluatorSettings, report.job.totalCases]);
  }
  const source = config(base);
  const plan = base.experiment.plan;
  if (!source || source !== config(candidate) || base.experiment.id === candidate.experiment.id ||
      plan.mode !== 'device_execute_then_score' || !plan.evaluators.length) return;
  const caseIds = [...new Set(base.results.map(row => row.caseId))];
  if (caseIds.length !== base.job?.totalCases) return;
  const key = (row: Pick<ExperimentResult, 'caseId' | 'evaluator'>) =>
    JSON.stringify([row.caseId, row.evaluator.key, row.evaluator.version]);
  const index = (report: ExperimentReport) => new Map(report.results.map(row => [key(row), row]));
  const left = index(base);
  const right = index(candidate);
  if (left.size !== caseIds.length * plan.evaluators.length || left.size !== right.size ||
    left.size !== base.results.length || right.size !== candidate.results.length) return;
  const originals = new Set(base.results.map(row => row.traceId));
  if (candidate.results.some(row => originals.has(row.traceId))) return;
  const rows = [];
  for (const caseId of caseIds) for (const evaluator of plan.evaluators) {
    const id = key({ caseId, evaluator });
    const original = left.get(id);
    const changed = right.get(id);
    if (!original || !changed || !original.traceId || !changed.traceId || original.traceId === changed.traceId) return;
    if (original.status === 'scored' && changed.status === 'scored' &&
        (original.minimum !== changed.minimum || original.maximum !== changed.maximum)) return;
    const before = effectiveExperimentScore(original);
    const after = effectiveExperimentScore(changed);
    const points = changed.evidence?.points;
    const first = Array.isArray(points) ? points[0]?.evidence?.json : undefined;
    const rejectedIds = evaluator.key === 'preset-team-valid-ids' && (changed.evidence?.formatViolation === true ||
      (Array.isArray(first?.extra) && first.extra.length > 0));
    const previous = original.evidence?.points;
    const lostCheck = evaluator.key === 'preset-team-checks' && Array.isArray(previous) &&
      previous.some((point, i) => point?.score === 100 && (!Array.isArray(points) || points[i]?.label !== point.label ||
        points[i]?.score !== 100 && points[i]?.status !== 'not_applicable'));
    const incomplete = original.evidence?.incomplete === true || changed.evidence?.incomplete === true;
    const missing = evaluator.key === 'preset-team-valid-ids' && Array.isArray(first?.missing) ? first.missing.length : undefined;
    rows.push({ id, caseId, evaluator, before, after, rejectedIds, lostCheck, incomplete, missing, delta: before == null || after == null ? undefined : after - before,
      original: original.traceId, changed: changed.traceId });
  }
  return rows;
}

/** Only choose complete, pre-installed team configurations. This flow never edits the original asset. */
export function teamRetestDrafts(base: ExperimentReport, available: readonly TeamAsset[], singles: TeamAsset[], combined?: TeamAsset, repeats = 1) {
  if (![1, 2, 3].includes(repeats)) return;
  const { plan, state } = base.experiment;
  if (plan.mode !== 'device_execute_then_score' || !plan.collaboration || state !== 'completed' ||
      !base.job?.totalCases || base.job.completedCases !== base.job.totalCases || base.traceLinksPending ||
      !singles.length || singles.length > 5 || (singles.length > 1) !== !!combined) return;
  const original = plan.collaboration.assetRef;
  const rounds = [original, ...singles, ...(combined ? [combined] : [])];
  if (new Set(rounds.map(r => r.name)).size !== rounds.length ||
    !rounds.every(r => r.kind === original.kind && matchesTeamAsset(available, r))) return;
  const { dataset, executionTarget, deviceSelection, agentVersion, caseIds, concurrency,
    agentTimeoutSeconds, evaluators, evaluatorDefaults, evaluatorSettings } = plan;
  return rounds.flatMap((assetRef, i) => Array.from({ length: repeats }, (_, repeat): ExperimentDraft => ({
    name: (base.experiment.id.slice(0, 8) + ' · ' + (i + 1) + (repeats > 1 ? '.' + (repeat + 1) : '') + ' · ' + assetRef.name).slice(0, 100),
    plan: { mode: 'device_execute_then_score', dataset, executionTarget, deviceSelection, agentVersion, caseIds,
      concurrency, agentTimeoutSeconds, evaluators, evaluatorDefaults, evaluatorSettings, collaboration: { mode: 'team', assetRef } },
  })));
}

// Reports are ordered by variant, then repetition. Never reuse an execution as an independent sample.
export function pairedTeamMatrix(reports: ExperimentReport[], repeats: number) {
  if (![1, 2, 3].includes(repeats) || reports.length < 2 * repeats || reports.length > 7 * repeats ||
      reports.length % repeats || new Set(reports.map(r => r.experiment.id)).size !== reports.length) return;
  const seen = new Set<string>();
  const variants: string[] = [];
  const groups = [];
  for (let offset = 0; offset < reports.length; offset += repeats) {
    const pairs = [];
    const batch = reports.slice(offset, offset + repeats);
    let name = '';
    for (const [index, report] of batch.entries()) {
      const plan = report.experiment.plan;
      if (plan.mode !== 'device_execute_then_score' || !plan.collaboration) return;
      const asset = plan.collaboration.assetRef;
      if (!index) { variants.push(asset.name); name = asset.name; }
      const first = batch[0].experiment.plan;
      if (first.mode !== 'device_execute_then_score' || !first.collaboration ||
          !matchesTeamAsset([first.collaboration.assetRef], asset)) return;
      const traces = new Map<string, string>();
      const cases = new Map<string, string>();
      for (const entry of report.results) {
        if (!entry.traceId || seen.has(entry.traceId) || traces.has(entry.traceId) && traces.get(entry.traceId) !== entry.caseId) return;
        if (cases.has(entry.caseId) && cases.get(entry.caseId) !== entry.traceId) return;
        cases.set(entry.caseId, entry.traceId);
        traces.set(entry.traceId, entry.caseId);
      }
      for (const id of traces.keys()) seen.add(id);
      if (offset || index) {
        const rows = compareTeamReports(reports[offset ? index : 0], report);
        if (!rows) return;
        if (offset) pairs.push(...rows);
      }
    }
    if (offset) groups.push({ name, pairs, ids: batch.map(r => r.experiment.id) });
  }
  if (new Set(variants).size !== variants.length) return;
  return groups;
}

/** Paired deltas for review. Only server-verified candidate evidence can authorize publication. */
export function teamScoreSummary(rows: NonNullable<ReturnType<typeof compareTeamReports>>) {
  const grouped = new Map<string, typeof rows>();
  for (const row of rows) {
    const id = JSON.stringify([row.evaluator.key, row.evaluator.version]);
    const group = grouped.get(id) ?? [];
    group.push(row);
    grouped.set(id, group);
  }
  return [...grouped.values()].map(group => {
    const deltas = group.flatMap(row => row.delta === undefined ? [] : [row.delta]);
    const totals = new Map<string, { sum: number; count: number }>();
    for (const row of group) {
      const record = totals.get(row.caseId) ?? { sum: 0, count: 0 };
      record.sum += row.delta ?? 0;
      record.count++;
      totals.set(row.caseId, record);
    }
    const mean = deltas.length === group.length && new Set([...totals.values()].map(row => row.count)).size === 1
      ? [...totals.values()].reduce((sum, row) => sum + row.sum / row.count, 0) / totals.size : undefined;
    return { evaluator: group[0].evaluator, mean, pairs: deltas.length, total: group.length,
      regressions: [...new Set(group.filter(row => row.delta != null && row.delta < 0).map(row => row.caseId))] };
  });
}

// Only export checked member references, never raw tool input, output or report text.
export function teamReviewCalls(report: ExperimentReport) {
  return report.results.flatMap(result => {
    if (result.evaluator.key !== 'preset-team-checks' || !Array.isArray(result.evidence?.points)) return [];
    return result.evidence.points.flatMap(point => {
      const proof = point?.evidence?.json;
      const skill = proof?.check?.skill;
      const member = proof?.subjectId;
      if (typeof skill !== 'string' || !skill || typeof member !== 'string' || !member ||
          !teamPointLink(point, result.traceId)) return [];
      return [{ caseId: result.caseId, run: report.experiment.id, member, skill,
        traceId: String(proof.traceId), spanId: String(proof.spanId), passed: point.score === 100 }];
    });
  });
}

/** Review observed deltas independently of installation and release permissions. */
export function teamReviewChecks(rows: NonNullable<ReturnType<typeof compareTeamReports>>) {
  const metrics = teamScoreSummary(rows);
  const primary = metrics[0]?.mean;
  const affected = (predicate: (row: typeof rows[number]) => boolean) =>
    [...new Set(rows.filter(predicate).map(r => r.caseId))];
  const incomplete = affected(row => row.delta == null || row.incomplete);
  const regressions = affected(row => (row.delta ?? 0) < 0);
  const violations = affected(row => row.rejectedIds || row.lostCheck);
  const remaining = affected(row => (row.missing ?? 0) > 0);
  const meetsScoreCriteria = primary != null && primary >= 1 && !incomplete.length &&
    !regressions.length && !violations.length && metrics.every(m => m.mean != null);
  return { minimumGain: 1, primary, incomplete, regressions, violations, remaining, meetsScoreCriteria };
}

export function metricId(ref: EvaluatorRef) {
  return JSON.stringify([ref.key, ref.version]);
}

export function experimentEvaluators(plan: Experiment['plan']): EvaluatorRef[] {
  return plan.mode === 'benchmark' ? [{ key: plan.evaluatorKey, version: '1' }, ...plan.additionalEvaluators ?? []] : plan.evaluators;
}

// A column represents one evaluator version, even when it has not produced any scores yet.
export function indexExperimentResults(plan: Experiment['plan'] | undefined, results: readonly ExperimentResult[]) {
  const grouped = new Map<string, Map<string, ExperimentResult>>();
  const refs = new Map((plan ? experimentEvaluators(plan) : []).map(ref => [metricId(ref), ref]));
  for (const result of results) {
    if ('provisional' in result && result.provisional) continue;
    const id = metricId(result.evaluator);
    refs.set(id, result.evaluator);
    const group = grouped.get(result.caseId) ?? new Map<string, ExperimentResult>();
    group.set(id, result);
    grouped.set(result.caseId, group);
  }
  return { grouped, refs };
}

export function evaluatorScoreSummary(plan: Experiment['plan'] | undefined, results: readonly ExperimentResult[]) {
  const { grouped, refs } = indexExperimentResults(plan, results);
  const byCase = new Map<string, readonly ExperimentResult[]>();
  const totals = new Map<string, { sum: number; count: number; name?: string }>();
  for (const [caseId, row] of grouped) {
    byCase.set(caseId, [...row.values()]);
    for (const [id, result] of row) {
      const total = totals.get(id) ?? { sum: 0, count: 0 };
      if (typeof result.evidence?.evaluatorName === 'string') total.name ||= result.evidence.evaluatorName.trim();
      const value = effectiveExperimentScore(result);
      if (value !== undefined && Number.isFinite(value)) {
        total.sum += value;
        total.count++;
      }
      totals.set(id, total);
    }
  }
  const columns = [...refs].map(([id, ref]) => {
    const total = totals.get(id);
    return { ...ref, id, count: total?.count ?? 0, average: total?.count ? total.sum / total.count : undefined, name: total?.name };
  });
  return { columns, byCase };
}

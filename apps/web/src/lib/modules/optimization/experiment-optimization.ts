import { experimentCaseHref } from '../evaluation/experiment-case-page';
import type { SkillCandidate, SkillCandidateStatus, SourceFinding, SourcePointRef, TraceVerificationTarget, VerificationRound } from '../../api/modules/optimization/skill-candidates';
import type { WorkbenchExperiment, WorkbenchExperimentCatalog } from '../../api/modules/evaluation/workbench-evaluation';

export function optimizationTargets(skills: readonly {
  name: string; activeVersion: number; versions: readonly { version: number }[];
}[]) {
  return skills.flatMap(skill => {
    const versions = skill.versions.map(v => v.version).filter(v => v > 0).sort((a, b) => b - a);
    if (!versions.length) return [];
    const version = versions.includes(skill.activeVersion) ? skill.activeVersion : versions[0];
    return [{ name: skill.name, version, versions }];
  });
}

type Finding = Omit<SourceFinding, 'digest'>;
type Point = Pick<Finding, 'category' | 'title' | 'change' | 'diagnosisId' | 'findingIndex'>;

export function sourcePointRef({ category, diagnosisId, findingIndex }: Finding): SourcePointRef | undefined {
  if (category !== 'diagnosis' || !diagnosisId?.trim() || findingIndex === undefined ||
      !Number.isSafeInteger(findingIndex) || findingIndex < 0) return;
  return { diagnosisId, findingIndex };
}

export function optimizationFindings(faults: readonly SourceFinding[], confirmed?: readonly SourceFinding[]): Finding[] {
  // Historical tasks keep the exact selection, including suggestions saved before diagnosis runs.
  if (confirmed) return [...confirmed];
  const points = new Map<string, SourceFinding>();
  for (const point of faults) {
    const ref = sourcePointRef(point);
    if (ref) points.set(JSON.stringify(ref), point);
  }
  return [...points.values()];
}

export function replayablePoint<T extends Finding>(point: T): point is T & { experimentId:string } {
  return !!point.experimentId && (!point.diagnosisId || !!point.traceSource);
}

// Older rule checks embedded the role label in the title. Keep the stored finding intact.
export function findingTitle({ title, team }: Pick<Finding, 'title' | 'team'>) {
  const prefix = team?.member && team.member + ' · ';
  return prefix && title.startsWith(prefix) ? title.slice(prefix.length).trim() || title : title;
}

export function findingExperimentHref({ experimentId, caseIds }: Finding) {
  if (!experimentId) return;
  return caseIds[0] ? experimentCaseHref(experimentId, caseIds[0]) : '/experiments/' + encodeURIComponent(experimentId);
}

// Only merge formatting variants. Distinct instructions, numbers and file names remain significant.
const normalizedFinding = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').replace(/[。.]+$/u, '');

export function groupFindings<P extends Point>(points: readonly P[]) {
  const groups = new Map<string, { key: string; points: P[] }>();
  for (const point of points) {
    const key = JSON.stringify([point.category, normalizedFinding(point.title), normalizedFinding(point.change)]);
    const group = groups.get(key) ?? { key, points: [] };
    group.points.push(point);
    groups.set(key, group);
  }
  return [...groups.values()];
}

// Keep equivalent findings together, but select their sources independently when arriving from a report.
export function findingSelection(items: Finding[], initial: string[] | undefined, choices: ReadonlyMap<string, boolean>) {
  const preferred = initial && new Set(initial);
  const ordered = preferred ? [...items.filter(p => preferred.has(p.id)), ...items.filter(p => !preferred.has(p.id))] : items;
  const groups = groupFindings(ordered);
  const points = ordered.filter(p => choices.get(p.id) ?? preferred?.has(p.id) ?? true);
  return { groups, points };
}

type CatalogTarget = WorkbenchExperimentCatalog['executionTargets'][number];
export type VerificationDevice = CatalogTarget & { agent: string };
export const minTraceTimeout = 30;

export function traceTimeoutLimit(device?: CatalogTarget) {
  return Math.min(300, device?.maxTimeoutSeconds ?? 300);
}

export function verificationDevices(targets: readonly CatalogTarget[]) {
  const devices = new Map<string, VerificationDevice>();
  for (const target of targets) {
    if (target.supportsSkillSnapshot && !target.supportsTriggerRouting && target.agent?.trim() &&
        target.key.trim() && traceTimeoutLimit(target) >= minTraceTimeout) {
      devices.set(target.key, { ...target, agent: target.agent });
    }
  }
  return [...devices.values()];
}

// A device and its models belong to a specific agent. Never carry either across agent changes.
export function traceTargetFor(sourceExperimentId: string, devices: readonly VerificationDevice[],
  agent = '', executionTarget?: string): TraceVerificationTarget {
  const instances = devices.filter(item => item.agent === agent);
  const instance = executionTarget === undefined && instances.length === 1 ? instances[0]
    : instances.find(item => item.key === executionTarget);
  return { sourceExperimentId, agent, executionTarget: instance?.key ?? '',
    agentTimeoutSeconds: Math.min(120, traceTimeoutLimit(instance)) };
}

export function validTraceTarget(target: TraceVerificationTarget, devices: readonly VerificationDevice[]) {
  const instance = devices.find(item => item.key === target.executionTarget && item.agent === target.agent);
  return !!instance && (!target.model || instance.models.includes(target.model)) &&
    Number.isInteger(target.agentTimeoutSeconds) && target.agentTimeoutSeconds >= minTraceTimeout &&
    target.agentTimeoutSeconds <= traceTimeoutLimit(instance);
}

// Only validate pinned settings. A trace gets a new target, and older reviews may omit the original host.
export function sourceConfigurationIssue(source: WorkbenchExperiment | undefined, targets: readonly CatalogTarget[]) {
  const { agent, host, model } = source?.review ?? {};
  if (source?.traceSource !== 'generate') return;
  if (source.preset === 'trigger') {
    if (model && !targets.some(item => item.supportsTriggerRouting && item.models.includes(model))) return 'sourceTriggerUnavailable';
    return;
  }
  if (!agent || !host) return;
  const instances = verificationDevices(targets).filter(device => device.agent === agent && device.key.startsWith(host + ':'));
  if (!instances.length) return 'sourceInstanceUnavailable';
  if (model && !instances.some(device => device.models.includes(model))) return 'sourceModelUnavailable';
}

export function verificationSelection(points: readonly Omit<SourceFinding, 'digest'>[], experiments: readonly WorkbenchExperiment[],
  targets: readonly CatalogTarget[], choices: ReadonlyMap<string, TraceVerificationTarget>) {
  const devices = verificationDevices(targets);
  const reviews = points.filter(replayablePoint);
  const sources = [...new Set(reviews.map(point => point.experimentId))];
  const rows = sources.map(id => {
    const experiment = experiments.find(item => item.id === id);
    const matches = reviews.filter(point => point.experimentId === id);
    const review = experiment?.review;
    // The server pins traceSource only after verifying the case and the exact Skill version.
    // External trace experiments need not be listed in this Skill's experiment catalog.
    const source = matches[0].traceSource ?? experiment?.traceSource;
    const usable = !!source && (!experiment || experiment.traceSource === source) && matches.every(point =>
      point.diagnosisId ? point.traceSource === source :
        (!point.traceSource || point.traceSource === source) && !!experiment?.caseCount && !!review?.failed &&
          review.findings.some(item => item.id === point.id));
    const target = source === 'existing' ? choices.get(id) ?? traceTargetFor(id, devices) : undefined;
    const issue = usable ? sourceConfigurationIssue(experiment, targets) : 'stale';
    return { id, matches, experiment, issue, target };
  });
  const traceTargets = rows.flatMap(row => row.target ? [row.target] : []);
  const missing = rows.filter(row => row.target && (row.target.sourceExperimentId !== row.id || !validTraceTarget(row.target, devices)));
  const total = rows.reduce((sum, row) => sum + (row.experiment?.caseCount ?? 0), 0);
  const valid = rows.length > 0 && !rows.some(row => row.issue) && !missing.length;
  return { rows, devices, total, valid, missing, plan: { sources, ...(traceTargets.length && { traceTargets }) } };
}

export function manuallyVerified(record: Pick<SkillCandidate, 'status' | 'verificationMode'>) {
  return record.status === 'manual_verified' || (record.status === 'published' && record.verificationMode === 'manual');
}

// Each case has one link, even if a protected result dropped and the case also failed.
export function verificationCaseGroups({ failedCaseIds = [], protectedCaseIds = [] }:
  Pick<VerificationRound['experiments'][number], 'failedCaseIds' | 'protectedCaseIds'>) {
  const failed = new Set(failedCaseIds);
  const dropped = new Set(protectedCaseIds);
  return [
    { label: 'failedAndProtected', ids: failedCaseIds.filter(id => dropped.has(id)) },
    { label: 'protectedCases', ids: protectedCaseIds.filter(id => !failed.has(id)) },
    { label: 'failedCases', ids: failedCaseIds.filter(id => !dropped.has(id)) },
  ].filter(group => group.ids.length);
}

export function sourceGroups<T extends { id: string; optimization?: { round: number; sourceExperimentId: string } }>(
  items: T[], sources: T[],
) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = item.optimization?.sourceExperimentId;
    if (!id) continue;
    const items = groups.get(id) ?? [];
    items.push(item);
    groups.set(id, items);
  }
  const rounds: T[] = [];
  let missingSource = false;
  for (const [id, rows] of groups) {
    const baseline = sources.find(row => row.id === id);
    if (baseline) rounds.push(baseline);
    else missingSource = true;
    rounds.push(...rows.sort((a, b) => a.optimization!.round - b.optimization!.round));
  }
  return { rounds, missingSource };
}

export function workflowStep(status?: SkillCandidateStatus) {
  if (!status) return 1;
  if (status === 'published' || status === 'manual_verified') return 4;
  return status === 'pending_retest' ? 2 : 3;
}

export function optimizationProgress(status?: SkillCandidateStatus, step?: number, strategyReady = false, reviewReady = false) {
  const current = status === 'pending_retest' && reviewReady ? 3 : workflowStep(status);
  const availableThrough = status === 'retest_passed' || status === 'manual_verified' || status === 'published' ? 4
    : !status && strategyReady ? 2 : current;
  return { phase: Math.min(step ?? current, availableThrough), availableThrough };
}

export function draftFiles(original: Record<string, string>, diff: NonNullable<SkillCandidate['diff']>,
  edits: Record<string, string>) {
  const files = { ...original };
  for (const { path, after } of diff) {
    if (after == null) delete files[path];
    else files[path] = Object.hasOwn(edits, path) ? edits[path] : after;
  }
  if (Object.keys(edits).some(key => !diff.some(file => file.path === key && file.after != null))) {
    throw new Error('INVALID_CANDIDATE_FILE');
  }
  return files;
}

import type { ExecutionDiagnosisReport, DebugProgressEvent, DebugResult, DebugStatus, SkillsResult } from '../../../lib/api/modules/diagnosis/execution-diagnosis';

export const debugModuleNames = {
  memory: 'Memory',
  reflection: 'Reflection',
  planning: 'Planning',
  action: 'Action',
  system: 'System',
} as const;

export type ModuleActivity = 'checking' | 'waiting' | 'awaiting_analysis' | 'evidence' | 'updates' | 'stage_done' | 'skipped' | 'failed' | 'interrupted' | 'unknown' | 'result' | 'missing';

export function getNewModuleSequences(previous: readonly DebugProgressEvent[], incoming: readonly DebugProgressEvent[]) {
  const sequences = new Map<string, number>();
  const lastSeq = previous.at(-1)?.seq ?? 0;
  for (const event of incoming) {
    if (event.seq > lastSeq && event.module && event.module !== 'skills' &&
      (event.state === 'update' || event.state === 'completed')) {
      sequences.set(event.module, event.seq);
    }
  }
  return sequences;
}

export function isActiveDebugTask(status?: DebugStatus) {
  return status === 'running' || status === 'pending';
}

export function preserveTaskProgress<T extends DebugResult | SkillsResult>(previous: T | undefined, incoming: T): T {
  const id = incoming.row?.id;
  const progress = incoming.progress && incoming.progress.runId !== id ? null : incoming.progress;
  if (id && previous?.row?.id === id) {
    if (isActiveDebugTask(incoming.row?.status) && !isActiveDebugTask(previous.row.status)) return previous;
    if (previous.progress?.runId === id && (previous.progress.events.at(-1)?.seq ?? 0) > (progress?.events.at(-1)?.seq ?? 0)) {
      return { ...incoming, progress: previous.progress };
    }
  }
  return progress === incoming.progress ? incoming : { ...incoming, progress };
}

export function getModuleActivity({ events, running, failed, unavailable, hasFinalReport, hasResult, now }: {
  events: readonly DebugProgressEvent[];
  running: boolean;
  failed: boolean;
  unavailable: boolean;
  hasFinalReport?: boolean;
  hasResult?: boolean;
  now: number;
}): ModuleActivity {
  if (hasFinalReport && hasResult) return 'result';
  if (failed) return 'interrupted';
  if (unavailable) return 'unknown';
  const phase = events.findLast(event => (!event.kind || event.kind === 'analysis' || event.kind === 'stage') &&
    ['started', 'running', 'completed', 'done', 'failed', 'skipped'].includes(event.state));
  if (phase?.state === 'failed') return 'failed';
  if (phase?.state === 'skipped') return 'skipped';
  if (hasFinalReport) return 'missing';
  if (phase?.state === 'completed' || phase?.state === 'done') return 'stage_done';
  const lastAt = Date.parse(events.at(-1)?.at ?? '');
  const recent = Number.isFinite(lastAt) && now - lastAt < 60_000;
  if (running && (phase?.state === 'started' || phase?.state === 'running')) return recent ? 'checking' : 'waiting';
  if (running && events.length && !recent) return 'awaiting_analysis';
  if (events.some(event => event.kind === 'analysis' || event.kind === 'stage' || !event.kind)) return 'updates';
  return events.length ? 'evidence' : 'missing';
}

type Issue = ExecutionDiagnosisReport['issues'][number];
type Check = NonNullable<ExecutionDiagnosisReport['phase1Grid']>[number];
type StepRecord = NonNullable<ExecutionDiagnosisReport['stepRecords']>[number];
type ModuleRecords = { issues: Issue[]; checks: Check[] };

function evidenceDetails({ evidence, reasoning }: Pick<Issue, 'evidence' | 'reasoning'>) {
  return [...new Set([evidence, reasoning].filter(Boolean))];
}

function matchingRecord(candidates: readonly StepRecord[], spanId?: string) {
  const anchored = spanId ? candidates.filter(record => record.spanId === spanId) : [];
  if (anchored.length === 1) return anchored[0];
  if (candidates.length === 1 && (!spanId || !candidates[0].spanId)) return candidates[0];
}

export function groupDebugReportEvidence({ issues, phase1Grid, stepRecords }: Pick<ExecutionDiagnosisReport, 'issues' | 'phase1Grid' | 'stepRecords'>) {
  const groups = new Map<string, ModuleRecords>();
  const recordsByStep = new Map<number, StepRecord[]>();
  function group(module: string) {
    const existing = groups.get(module);
    if (existing) return existing;
    const entries: ModuleRecords = { issues: [], checks: [] };
    groups.set(module, entries);
    return entries;
  }
  for (const issue of issues) group(issue.module).issues.push(issue);
  for (const check of phase1Grid ?? []) group(check.module).checks.push(check);
  for (const record of stepRecords ?? []) {
    const candidates = recordsByStep.get(record.step) ?? [];
    candidates.push(record);
    recordsByStep.set(record.step, candidates);
  }

  const modules = Object.keys(debugModuleNames);
  const order = new Set([...modules, ...groups.keys()]);
  return {
    groups: [...order].flatMap(module => {
      const data = groups.get(module);
      if (!data) return [];
      const issueRows = data.issues.map(issue => ({
        ...issue, errorDetected: true, details: evidenceDetails(issue), key: 'issue:' + issue.id,
      }));
      const checkRows = data.checks.flatMap((check, index) => {
        const matches = check.errorDetected ? issueRows.filter(issue =>
          issue.step === check.step && issue.errorType === check.errorType &&
          (issue.spanId === check.spanId || !check.spanId)) : [];
        if (matches.length === 1) {
          const [issue] = matches;
          issue.details = [...new Set([...issue.details, ...evidenceDetails(check)])];
          return [];
        }
        return [{ ...check, details: evidenceDetails(check), key: `check:${check.step}:${index}` }];
      });
      const rows = [...issueRows, ...checkRows].sort((left, right) => left.step - right.step);
      const records = new Set<StepRecord>();
      for (const row of rows) {
        const record = matchingRecord(recordsByStep.get(row.step) ?? [], row.spanId);
        if (record) records.add(record);
      }
      return [{ module, rows, records: [...records] }];
    }),
    missingModules: modules.filter(module => !groups.has(module)),
  };
}

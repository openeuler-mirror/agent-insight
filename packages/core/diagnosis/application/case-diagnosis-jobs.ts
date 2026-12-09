import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { caseDiagnosisJobPrefix, type AgentDebugRecords, type StoredNativeDebugJob } from '../interfaces/internal/agent-debug-records';
import type { CaseDiagnosisSnapshot } from '../interfaces/case-diagnosis-service';
import type { CaseDiagnosisRecords } from '../interfaces/internal/case-diagnosis-records';
import type { NativeDebugReporter } from '../interfaces/internal/native-debug';
import type { AnalyzeDiagnosisRun } from '../interfaces/internal/trace-diagnostics';
import type { DiagnosisInput, DiagnosisModuleProgress, DiagnosisRun } from '../interfaces/diagnosis-service';
import { diagnosisError } from '../validation/diagnosis-input';
import { traceDiagnosticsAnalyzer } from './analyze-trace';
import { createNativeDebugWorker } from './native-debug-worker';

interface StoredCaseInput {
  diagnosis: DiagnosisInput;
  snapshot: CaseDiagnosisSnapshot;
}

function subjectId(experimentId: string, caseId: string) {
  return createHash('sha256').update(JSON.stringify([experimentId, caseId])).digest('hex');
}

function operationKey(subject: string, key: string) {
  return createHash('sha256').update(JSON.stringify([subject, key])).digest('hex');
}

function operationDigest(inputHash: string, resultIds: readonly string[]) {
  return createHash('sha256').update(JSON.stringify([inputHash, [...resultIds].sort()])).digest('hex');
}

function state(status: StoredNativeDebugJob['status']): DiagnosisRun['state'] {
  if (status === 'pending') return 'queued';
  if (status === 'done') return 'completed';
  return status === 'running' ? 'running' : 'failed';
}

export function createCaseDiagnosisJobs(records: AgentDebugRecords, previous: CaseDiagnosisRecords,
  analyze: AnalyzeDiagnosisRun, reportError: NativeDebugReporter) {
  const kind = 'case-diagnosis';
  const workOnce = createNativeDebugWorker(records, [kind], reportError, async (context, job) => {
    const input = job.input as StoredCaseInput;
    const saved = job.result as { progress?: readonly DiagnosisModuleProgress[] } | undefined;
    const progress = new Map(saved?.progress?.map(stage => [stage.module, stage]));
    const report = await analyze(context, job.id, input.diagnosis, input.snapshot, async (module, stage) => {
      progress.set(module, { module, state: stage, updatedAt: new Date().toISOString() });
      if (!await records.progress(context, job, { progress: [...progress.values()] })) {
        throw diagnosisError('CASE_DIAGNOSIS_LEASE_EXPIRED', 'conflict', 'The diagnosis is being recovered by another worker.');
      }
    });
    return { ...report, progress: [...progress.values()] };
  });
  return {
    workOnce,
    matchesRunId: (id: string) => id.startsWith(caseDiagnosisJobPrefix),
    async getRun(context: WorkspaceContext, id: string): Promise<DiagnosisRun> {
      const job = await records.job(context, kind, id);
      if (!job) throw diagnosisError('DIAGNOSIS_RUN_NOT_FOUND', 'not-found', 'The diagnosis run was not found.');
      if (job.status === 'done') return { ...(job.result as DiagnosisRun), createdAt: job.createdAt };
      const { diagnosis, snapshot } = job.input as StoredCaseInput;
      const partial = job.result as { progress?: DiagnosisModuleProgress[] } | undefined;
      const progress = partial?.progress?.map(step => job.status === 'failed' && step.state === 'running'
        ? { ...step, state: 'failed' as const, updatedAt: job.finishedAt ?? step.updatedAt } : step);
      return { id, createdAt: job.createdAt, state: state(job.status), analyzer: diagnosis.analyzer ?? traceDiagnosticsAnalyzer,
        caseSnapshot: snapshot, evidence: diagnosis.evidence, progress, failure: job.error };
    },
    startCaseRun: previous.startCaseRun,
    async findQueuedCaseRun(context: WorkspaceContext, experimentId: string, caseId: string, key: string, inputHash: string,
      resultIds: readonly string[]) {
      const operation = operationKey(subjectId(experimentId, caseId), key);
      const job = await records.previouslySubmitted(context, kind, operation, operationDigest(inputHash, resultIds));
      return job && { id: job.id };
    },
    async queueCaseRun(context: WorkspaceContext, diagnosis: DiagnosisInput, key: string, snapshot: CaseDiagnosisSnapshot) {
      const subject = subjectId(snapshot.experimentId, snapshot.caseId);
      const digest = operationDigest(snapshot.inputHash, snapshot.results.map(result => result.id));
      const job = await records.submit(context, kind, { subjectId: subject, key: operationKey(subject, key), digest,
        fingerprint: snapshot.inputHash, input: { diagnosis, snapshot } satisfies StoredCaseInput });
      return { id: job.id };
    },
    async listCaseRuns(context: WorkspaceContext, subject: { experimentId: string; caseId: string }) {
      const [old, jobs] = await Promise.all([previous.listCaseRuns(context, subject),
        records.list(context, kind, subjectId(subject.experimentId, subject.caseId))]);
      return [...old, ...jobs.map(job => ({ id: job.id, state: state(job.status), createdAt: job.createdAt }))]
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
        .slice(0, 10);
    },
  };
}

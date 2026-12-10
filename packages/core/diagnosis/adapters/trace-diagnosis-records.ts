import type { TraceDiagnosisRun as DiagnosisRun, DiagnosisModule } from '../interfaces/trace-diagnosis-run-service';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { DiagnosisInput, DiagnosisRunService } from '../interfaces/diagnosis-service';
import { traceDiagnosticsAnalyzer } from '../application/analyze-trace';
import type { AnalyzeTrace, ReportDiagnosisProgress, TraceDiagnosisRecords } from '../interfaces/internal/trace-diagnostics';
import { diagnosisError } from '../validation/diagnosis-input';
import type { CaseDiagnosisSnapshot } from '../interfaces/case-diagnosis-service';
import { diagnosisOptimizationEvidence } from '../application/diagnosis-optimization-evidence';

interface Selector { projectId: string; workspaceId: string; ownerId: string; value: string }
interface Row { input_digest: string; report_json: string; experiment_id?: string | null; case_id?: string | null }
interface CaseIdentity { experimentId: string; caseId: string }
const fields = (row: Selector) => [row.projectId, row.workspaceId, row.ownerId, row.value];
const scope = 'WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const readOperation = statement<'read', Selector, Row>('read', 'diagnosis.read-trace-operation',
  'SELECT input_digest, report_json FROM diagnosis_trace_runs ' + scope + ' AND operation_key=$4', fields);
const readRun = statement<'read', Selector, Row>('read', 'diagnosis.read-trace-run',
  'SELECT input_digest, report_json, experiment_id, case_id FROM diagnosis_trace_runs ' + scope + ' AND run_id=$4', fields);
const listCaseRuns = statement<'read', Omit<Selector, 'value'> & CaseIdentity, { run_id: string; created_at: Date | string }>('read',
  'diagnosis.list-case-runs', 'SELECT run_id, created_at FROM diagnosis_trace_runs ' + scope +
  ' AND experiment_id=$4 AND case_id=$5 ORDER BY created_at DESC, run_id DESC LIMIT 10',
  input => [input.projectId, input.workspaceId, input.ownerId, input.experimentId, input.caseId]);
const saveRun = statement<'write', Selector & { digest: string; run: DiagnosisRun; subject?: CaseIdentity }, never>('write', 'diagnosis.save-trace-run',
  `INSERT INTO diagnosis_trace_runs (project_id, workspace_id, owner_id, operation_key, input_digest, run_id, report_json, created_at, experiment_id, case_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,CURRENT_TIMESTAMP,$8,$9)`,
  input => [...fields(input), input.digest, input.run.id, JSON.stringify(input.run), input.subject?.experimentId ?? null, input.subject?.caseId ?? null]);
const runPrefix = 'diagnosis-run-';

export function createTraceDiagnosisRecords(runner: TransactionRunner<WorkspaceContext>, projectId: string,
  analyze: AnalyzeTrace): TraceDiagnosisRecords {
  const operations = registerTransactions(runner, 'workspace', 'diagnosis.trace-runs');
  const runReplay = operations.snapshot('replay', async (db, _context, operation: Selector) => (await db.query(readOperation, operation)).at(0));
  const runStartRun = operations.transaction('start-run', async (
    db, _context, operation: Selector, fingerprint: string, run: DiagnosisRun,
    subject: CaseIdentity | undefined,
  ) => { await db.execute(saveRun, { ...operation, digest: fingerprint, run, subject }); });
  const runGetRun = operations.snapshot('get-run', async (db, _context, lookup: Selector) => (await db.query(readRun, lookup)).at(0));
  const runReadOptimizationSource = operations.snapshot('read-optimization-source', async (
    db, context, id: string,
  ) => (await db.query(readRun, selector(context, id)))[0]);
  const runListCaseRuns = operations.snapshot('list-case-runs', (
    db, context, subject: CaseIdentity,
  ) => db.query(listCaseRuns, { ...selector(context, ''), ...subject }));

  function selector(context: WorkspaceContext, value: string) {
    if (context.projectId !== projectId || context.workspaceId !== projectId || !context.principalId) {
      throw diagnosisError('PROJECT_FORBIDDEN', 'forbidden', '没有该项目的诊断访问权限。');
    }
    return { projectId, workspaceId: context.workspaceId, ownerId: context.principalId, value };
  }

  async function analyzeRun(context: WorkspaceContext, id: string, input: DiagnosisInput, caseSnapshot?: CaseDiagnosisSnapshot,
    reportProgress?: ReportDiagnosisProgress): Promise<DiagnosisRun> {
    const progress: NonNullable<DiagnosisRun['progress']>[number][] = [];
    const update: ReportDiagnosisProgress = async (module, state) => {
      const previous = progress.findIndex(step => step.module === module);
      if (previous === -1) progress.push({ module, state });
      else progress[previous] = { module, state };
      await reportProgress?.(module, state);
    };
    if (caseSnapshot) await update('evaluation', 'running');
    const scoreFindings = caseSnapshot?.results.flatMap(result => result.score === null ? [] : [{
      code: 'CASE_DIAGNOSIS_RECORDED_SCORE',
      explanation: `Recorded score from ${result.evaluator} (${result.version ?? 'unknown version'}): ${result.score}.`,
      evidence: input.evidence,
    }]);
    if (caseSnapshot) await update('evaluation', 'completed');
    const { findings, report, skills } = await analyze(context, input.evidence, scoreFindings, caseSnapshot, update);
    return { id, state: 'completed', analyzer: input.analyzer ?? traceDiagnosticsAnalyzer, findings, report, evidence: input.evidence,
      caseSnapshot, progress, ...(skills.length && { skills }) };
  }

  async function startRun(context: WorkspaceContext, input: DiagnosisInput, key: string, subject?: CaseDiagnosisSnapshot) {
    const operation = selector(context, subject ? 'case:' + createHash('sha256')
      .update(JSON.stringify([subject.experimentId, subject.caseId, key])).digest('hex') : key);
    const analyzer = input.analyzer ?? traceDiagnosticsAnalyzer;
    if (analyzer.key !== traceDiagnosticsAnalyzer.key || analyzer.version !== traceDiagnosticsAnalyzer.version) {
      throw diagnosisError('DIAGNOSIS_ANALYZER_UNAVAILABLE', 'unsupported-operation', '不支持指定的诊断器版本。');
    }
    const fingerprint = createHash('sha256').update(JSON.stringify([
      analyzer.key, analyzer.version, input.evidence.map(({ traceId, artifact }) => [traceId, artifact.id, artifact.revision, artifact.digest]),
      ...(subject ? [subject.inputHash] : []),
    ])).digest('hex');
    async function replay() {
      const row = await runReplay(context, operation);
      if (!row) return undefined;
      if (row.input_digest !== fingerprint) {
        throw diagnosisError('DIAGNOSIS_IDEMPOTENCY_CONFLICT', 'conflict', '此操作编号已用于其他诊断输入。');
      }
      return { id: (JSON.parse(row.report_json) as DiagnosisRun).id };
    }
    const prior = await replay();
    if (prior) return prior;
    const run = await analyzeRun(context, runPrefix + randomUUID(), input, subject);
    try {
      await runStartRun(context, operation, fingerprint, run, subject);
    } catch (error) {
      if (!hasStorageUniqueConflict(error)) throw error;
      const duplicate = await replay();
      if (!duplicate) throw error;
      return duplicate;
    }
    return { id: run.id };
  }

  const reportService: DiagnosisRunService & { matchesRunId(id: string): boolean } = {
    matchesRunId: id => id.startsWith(runPrefix),
    startRun: (context, input, key) => startRun(context, input, key),
    async getRun(context, id) {
      const lookup = selector(context, id);
      const row = await runGetRun(context, lookup);
      if (!row) throw diagnosisError('DIAGNOSIS_RUN_NOT_FOUND', 'not-found', '找不到诊断记录。');
      return JSON.parse(row.report_json) as DiagnosisRun;
    },
  };
  return {
    ...reportService,
    analyzeRun,
    async readOptimizationSource(context: WorkspaceContext, id: string) {
      const row = await runReadOptimizationSource(context, id);
      if (!row) throw diagnosisError('DIAGNOSIS_RUN_NOT_FOUND', 'not-found', '找不到诊断记录。');
      const result = JSON.parse(row.report_json) as DiagnosisRun;
      return diagnosisOptimizationEvidence(result, row.experiment_id ?? undefined);
    },
    startCaseRun(context: WorkspaceContext, input: DiagnosisInput, key: string, subject: CaseDiagnosisSnapshot) {
      return startRun(context, input, key, subject);
    },
    async listCaseRuns(context: WorkspaceContext, subject: CaseIdentity) {
      const rows = await runListCaseRuns(context, subject);
      return rows.map(row => ({
        id: row.run_id, createdAt: new Date(row.created_at).toISOString(), state: 'completed' as const,
      }));
    },
  };
}

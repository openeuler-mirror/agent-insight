import { createHash } from 'node:crypto';
import { createTraceDiagnosisRecords } from '../../packages/core/diagnosis/adapters/trace-diagnosis-run-records';
import type { TraceDiagnosisReport } from '../../packages/core/diagnosis/interfaces/execution-diagnosis-service';
import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import type { ArtifactRef } from '../../packages/core/foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../packages/core/foundation/storage/interfaces/artifacts/store';
import type { TransactionRunner } from '../../packages/core/foundation/storage/interfaces/transactional/session';
import { registerTransactions } from '../../packages/core/foundation/storage/runtime/operation-host';
import { defineStatement } from '../../packages/core/foundation/storage/runtime/statements';

type Input = { jobId: string; report: TraceDiagnosisReport; original: unknown };
type Receipt = { jobId: string; subject: string; digest: string; traceId: string };
type Row = Receipt & { context: WorkspaceContext; input: string; result: string; at: string };
const scope = (r: Row) => [r.context.projectId, r.context.workspaceId, r.context.principalId];
const job = defineStatement<'write', Row, never>('write', 'witty.completed-debug',
  "INSERT INTO diagnosis_native_jobs(project_id,workspace_id,owner_id,kind,job_id,subject_id,fingerprint,status,input_json,result_json,request_id,created_at,finished_at) " +
  "VALUES ($1,$2,$3,'debug',$4,$5,$6,'done',$7,$8,$9,$10,$10) ON CONFLICT DO NOTHING",
  r => [...scope(r), r.jobId, r.subject, r.digest.slice(7), r.input, r.result, r.jobId, r.at], { utcParams: [10] });
// Preserve an existing head, including one deliberately cleared by its owner.
const head = defineStatement<'write', Row, never>('write', 'witty.debug-head',
  "INSERT INTO diagnosis_native_heads(project_id,workspace_id,owner_id,kind,job_id,subject_id) VALUES ($1,$2,$3,'debug',$4,$5) ON CONFLICT DO NOTHING",
  r => [...scope(r), r.jobId, r.subject]);
const sha = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

export function debugHistory(runner: TransactionRunner<WorkspaceContext>, artifacts: ArtifactStore) {
  const records = createTraceDiagnosisRecords(runner);
  const insert = registerTransactions(runner, 'workspace', 'witty.debug').transaction('completed', async (db, _ctx, r: Row) => {
    await db.execute(job, r);
    const [match] = await db.query(checkJob, r);
    if (!match || match.fingerprint !== r.digest.slice(7) || match.subject_id !== r.subject || match.status !== 'done' ||
        match.result_json !== r.result || match.input_json !== r.input) throw Error('Existing historical diagnosis differs');
    await db.execute(head, r);
  });
  return {
    async applyMatch(context: WorkspaceContext, subject: string, result: unknown, traceId: string) {
      const digest = sha(Buffer.from(JSON.stringify(result)));
      const body = { revision: 'witty:' + digest, result };
      const saved = await records.save(context, 'match', subject, subject, body);
      if (JSON.stringify(saved) !== JSON.stringify(body)) return undefined;
      return { digest, subject, traceId };
    },
    async verifyMatch(context: WorkspaceContext, r: Omit<Receipt,'jobId'>) {
      const row = await records.get<{revision: string; result: unknown}>(context, 'match', r.subject);
      if (!row || row.revision !== 'witty:' + r.digest || sha(Buffer.from(JSON.stringify(row.result))) !== r.digest)
        throw Error('Historical workflow comparison differs');
    },
    async apply(context: WorkspaceContext, item: Input, traceId: string): Promise<Receipt> {
      const subject = item.report.executionId;
      const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, report: item.report, legacyReport: item.original }));
      if (bytes.length > 16 * 1024 * 1024 || !Number.isFinite(Date.parse(item.report.generatedAt)))
        throw Error('Invalid historical diagnosis report size or time');
      const ref = await artifacts.put(context, (async function* () { yield bytes; })());
      const receipt = { jobId: item.jobId, subject, traceId, digest: sha(bytes) };
      const result = JSON.stringify({ report: item.report, artifact: ref, evidenceEvents: [] });
      const input = JSON.stringify({ evidence: { executionId: subject, traceId, steps: [] } });
      await insert(context, { context, ...receipt, at: new Date(item.report.generatedAt).toISOString(), input, result });
      return receipt;
    },
    async verify(context: WorkspaceContext, r: Receipt) {
      const saved = await records.job(context, 'debug', r.jobId);
      const result = saved?.result as { report?: TraceDiagnosisReport; artifact?: ArtifactRef } | undefined;
      if (saved?.subjectId !== r.subject || saved.status !== 'done' || saved.fingerprint !== r.digest.slice(7) ||
          result?.report?.executionId !== r.subject || result?.artifact?.digest !== r.digest) throw Error('Historical diagnosis mismatch');
      const chunks = [];
      for await (const bytes of await artifacts.read(context, result.artifact)) chunks.push(bytes);
      const packet = Buffer.concat(chunks);
      if (sha(packet) !== r.digest || JSON.stringify(JSON.parse(packet.toString()).report) !== JSON.stringify(result.report))
        throw Error('Historical diagnosis content mismatch');
    },
  };
}

const checkJob = defineStatement<'read', Row, {fingerprint: string; subject_id: string; status: string; result_json: string; input_json: string}>(
  'read', 'witty.check-completed-debug', "SELECT fingerprint,subject_id,status,result_json,input_json FROM diagnosis_native_jobs WHERE " +
  "project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND kind='debug' AND job_id=$4", r => [...scope(r), r.jobId]);

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Pool } from 'pg';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactStore } from '../../foundation/storage/interfaces/artifacts/store';
import { legacyId, type LegacyHarborCase, type LegacyHarborExperiment } from '../application/legacy-harbor-history';
import type { SavedBenchmarkArtifact } from '../application/benchmark-native-records';

type Ref = { digest: string; path: string };
type Head = { experiment_id: string; name: string; status: string; created_at_ms: string; current_run_id: string | null;
  binding_hash: string; binding_ref: string; dataset_id: string; dataset_hash: string; dataset_ref: string };
type Case = { case_id: string; trace_id: string | null; run_id: string | null; run_state: string | null;
  execution_hash: string | null; execution_ref: string | null; evaluation_id: string | null; result_hash: string | null; result_ref: string | null };
type Evidence = { artifact_id: string; name: string; kind: string; media_type: string; content_hash: string; size_bytes: string;
  storage_hash: string; storage_ref: string; job_id: string };
type LegacySource = { hub?: string; benchmarkKey?: string };
type Binding = {
  adapter: { evaluatorId: string };
  run_config: { clientId?: string; platform?: string; agent?: string; model?: string; harborAgentTimeoutOverrideSeconds?: number; executionConcurrency?: number };
  dataset_source?: LegacySource;
  cases: { id: string; input: string; dataset_case: { publicPayload: { taskId: string; datasetVersion: string } } }[];
};

export function openLegacyHarborHistory(connectionString: string, artifactRoot: string) {
  const pool = new Pool({ connectionString, max: 1, options: '-c default_transaction_read_only=on' });
  async function load<T>({ digest, path }: Ref): Promise<T> {
    if (!/^[a-f0-9]{64}$/.test(digest) || basename(path) !== digest) throw new Error('Invalid legacy artifact reference.');
    const handle = await open(join(artifactRoot, digest), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 128 * 1024 ** 2) throw new Error('Invalid legacy artifact size.');
      const bytes = await handle.readFile();
      if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Legacy artifact checksum does not match.');
      const { encoding, json } = JSON.parse(bytes.toString('utf8'));
      if (encoding !== 'experiment-json/v1' || typeof json !== 'string') throw new Error('Invalid legacy artifact encoding.');
      return JSON.parse(json) as T;
    } finally { await handle.close(); }
  }

  async function readEvidence(workspace: string, jobs: string[], id: string, caseId: string, runId: string,
    context: WorkspaceContext, artifacts?: ArtifactStore) {
    const { rows } = await pool.query<Evidence>(
      `SELECT artifact_id,name,kind,media_type,content_hash,size_bytes,storage_hash,storage_ref,job_id
       FROM benchmark_artifacts WHERE workspace_id=$1 AND job_id=ANY($2::text[]) ORDER BY artifact_id`, [workspace, jobs]);
    const saved: { jobId: string; artifact: SavedBenchmarkArtifact }[] = [];
    for (const file of rows) {
      const packet = await load<{ format: string; bytes_base64: string }>({ digest: file.storage_hash, path: file.storage_ref });
      const bytes = Buffer.from(packet.bytes_base64, 'base64');
      if (packet.format !== 'benchmark-bytes/v1' || bytes.length !== Number(file.size_bytes) ||
        createHash('sha256').update(bytes).digest('hex') !== file.content_hash) throw new Error('Legacy evidence checksum does not match.');
      const descriptor = { artifactId: legacyId('ba-' + runId + '-', id, caseId, file.artifact_id), name: file.name,
        kind: file.kind, mediaType: file.media_type, sizeBytes: bytes.length, sha256: 'sha256:' + file.content_hash };
      async function* content() { yield bytes; }
      saved.push({ jobId: file.job_id, artifact: { descriptor, ...(artifacts && { ref: await artifacts.put(context, content()) }) } });
    }
    return saved;
  }

  return {
    close: () => pool.end(),
    async *experiments(workspace: string, owner: string, context: WorkspaceContext, artifacts?: ArtifactStore): AsyncGenerator<LegacyHarborExperiment> {
      const { rows: heads } = await pool.query<Head>(
        `SELECT e.experiment_id,e.name,e.status,e.created_at_ms,e.current_run_id,b.binding_hash,b.binding_ref,b.dataset_id,
          d.content_hash AS dataset_hash,d.manifest_ref AS dataset_ref
         FROM experiment_heads e JOIN benchmark_experiment_bindings b
          ON b.workspace_id=e.workspace_id AND b.experiment_id=e.experiment_id
         JOIN asset_releases d ON d.workspace_id=b.workspace_id AND d.release_id=b.private_release_id
         JOIN benchmark_dataset_heads h ON h.workspace_id=e.workspace_id AND h.dataset_id=b.dataset_id
         WHERE e.workspace_id=$1 AND e.created_by=$2 AND e.state='active' AND e.scope='benchmark'
           AND h.adapter_key='harbor' AND e.experiment_id LIKE 'bexp_%'
         ORDER BY e.created_at_ms,e.experiment_id`, [workspace, owner]);
      for (const head of heads) {
        const binding = await load<Binding>({ digest: head.binding_hash, path: head.binding_ref });
        const dataset = await load<{ public_dataset: { name: string } }>({ digest: head.dataset_hash, path: head.dataset_ref });
        const config = binding.run_config;
        const { rows } = await pool.query<Case>(
          `SELECT c.case_id,c.trace_id,j.job_id AS run_id,j.protocol_state AS run_state,j.completion_hash AS execution_hash,
            j.completion_ref AS execution_ref,selected_job.job_id AS evaluation_id,r.content_hash AS result_hash,r.artifact_ref AS result_ref
           FROM experiment_cases c
           LEFT JOIN LATERAL (
            SELECT * FROM benchmark_jobs j WHERE j.workspace_id=c.workspace_id AND j.experiment_id=c.experiment_id
              AND j.case_id=c.case_id AND j.kind='execute' ORDER BY j.created_at_ms DESC,j.job_id DESC LIMIT 1
           ) j ON true
           LEFT JOIN experiment_result_slots s ON s.workspace_id=c.workspace_id AND s.case_id=c.case_id AND s.evaluator_id=$3
           LEFT JOIN result_receipts r ON r.workspace_id=s.workspace_id AND r.run_id=s.run_id AND r.case_key=s.case_id
             AND r.evaluator_slot=s.evaluator_id AND r.result_id=s.selected_result_id
           LEFT JOIN benchmark_jobs selected_job ON selected_job.workspace_id=r.workspace_id
             AND selected_job.parent_job_id=j.job_id AND selected_job.work_item_id=r.work_item_id
           WHERE c.workspace_id=$1 AND c.experiment_id=$2 AND c.state='active' ORDER BY c.ordinal`,
          [workspace, head.experiment_id, binding.adapter.evaluatorId]);
        const sources = new Map(binding.cases.map(item => [item.id, item]));
        const cases: LegacyHarborCase[] = [];
        for (const row of rows) {
          const source = sources.get(row.case_id);
          if (!source) throw new Error('Legacy Case has no frozen binding.');
          const packet = row.result_hash && row.result_ref ? await load<{ result: { score?: number; summary?: string; verdict?: string } }>(
            { digest: row.result_hash, path: row.result_ref }) : undefined;
          const execution = row.execution_hash && row.execution_ref ? await load<{ runFacts?: { traceId?: string }; error?: { code: string; message: string } }>(
            { digest: row.execution_hash, path: row.execution_ref }) : undefined;
          const jobs = [row.run_id, row.evaluation_id].filter((id): id is string => id !== null);
          const runId = legacyId('br-', head.experiment_id, row.case_id, row.run_id ?? '');
          const evidence = jobs.length ? await readEvidence(workspace, jobs, head.experiment_id, row.case_id, runId, context, artifacts) : [];
          const { taskId, datasetVersion } = source.dataset_case.publicPayload;
          cases.push({ id: row.case_id, input: source.input, taskId, datasetVersion,
            runId: row.run_id ?? undefined, runState: row.run_state ?? undefined, traceId: execution?.runFacts?.traceId ?? row.trace_id ?? undefined,
            evaluationId: row.evaluation_id ?? undefined, score: packet?.result.score, summary: packet?.result.summary,
            verdict: packet?.result.verdict, failure: execution?.error,
            submissions: evidence.filter(item => item.jobId === row.run_id).map(item => item.artifact),
            evidence: evidence.filter(item => item.jobId === row.evaluation_id).map(item => item.artifact) });
        }
        if (!cases.length) continue;
        yield { id: head.experiment_id, name: head.name, createdAt: new Date(Number(head.created_at_ms)).toISOString(), state: head.status,
          runId: head.current_run_id ?? undefined, datasetId: head.dataset_id, datasetName: dataset.public_dataset.name,
          hub: binding.dataset_source?.hub, benchmarkKey: binding.dataset_source?.benchmarkKey,
          clientId: config.clientId ?? '', platform: config.platform ?? '', agent: config.agent ?? '',
          model: config.model ?? '', timeoutSeconds: config.harborAgentTimeoutOverrideSeconds ?? 600, concurrency: config.executionConcurrency ?? 1, cases };
      }
    },
  };
}

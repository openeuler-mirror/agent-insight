import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Pool } from 'pg';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactStore } from '../../foundation/storage/interfaces/artifacts/store';
import { legacyId, type LegacyHarborCase, type LegacyHarborExperiment } from '../application/legacy-harbor-history';
import type { SavedBenchmarkArtifact } from '../interfaces/internal/benchmark-native-records';
import type { SavedScore } from '../interfaces/internal/experiment-feedback';
import type { DatasetValue } from '../interfaces/dataset-service';

type Ref = { digest: string; path: string };
type Head = { experiment_id: string; name: string; status: string; created_at_ms: string; current_run_id: string | null;
  binding_hash: string; binding_ref: string; dataset_id: string; dataset_hash: string; dataset_ref: string;
  metadata_hash: string; metadata_ref: string };
type Case = { case_id: string; trace_id: string | null; run_id: string | null; run_state: string | null;
  execution_hash: string | null; execution_ref: string | null; evaluation_id: string | null };
type ResultSlot = { case_id: string; result_id: string; evaluator_id: string; status: string;
  content_hash: string | null; artifact_ref: string | null; review_hash: string | null; review_ref: string | null };
type Comment = { annotation_id: string; case_id: string | null; result_id: string | null; actor_principal_id: string;
  payload_hash: string; payload_ref: string; created_at_ms: string };
type MachineResult = { score?: number; summary?: string; verdict?: string; errorMessage?: string;
  evidence?: Record<string, unknown>; points?: unknown[]; nativeMetrics?: DatasetValue; primaryMetric?: LegacyHarborCase['primaryMetric'] };
type Evidence = { artifact_id: string; name: string; kind: string; media_type: string; content_hash: string; size_bytes: string;
  storage_hash: string; storage_ref: string; job_id: string };
type LegacySource = { hub?: string; benchmarkKey?: string };
type Binding = {
  adapter: { evaluatorId: string };
  run_config: { clientId?: string; platform?: string; agent?: string; model?: string; harborAgentTimeoutOverrideSeconds?: number;
    executionConcurrency?: number; reliability?: unknown };
  dataset_source?: LegacySource;
  cases: { id: string; input: string; dataset_case: { publicPayload: { taskId: string; datasetVersion: string; metricDefinitions?: DatasetValue } } }[];
};

function scoreInRange(score: unknown): score is number {
  return typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100;
}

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
    async *experiments(workspace: string, owner: string, context: WorkspaceContext, artifacts?: ArtifactStore,
      resolveAuthor: (id: string) => string | undefined = id => id === owner ? context.principalId : undefined): AsyncGenerator<LegacyHarborExperiment> {
      const { rows: heads } = await pool.query<Head>(
        `SELECT e.experiment_id,e.name,e.status,e.created_at_ms,e.current_run_id,b.binding_hash,b.binding_ref,b.dataset_id,
          d.content_hash AS dataset_hash,d.manifest_ref AS dataset_ref,e.metadata_hash,e.metadata_ref
         FROM experiment_heads e JOIN benchmark_experiment_bindings b
          ON b.workspace_id=e.workspace_id AND b.experiment_id=e.experiment_id
         JOIN asset_releases d ON d.workspace_id=b.workspace_id AND d.release_id=b.private_release_id
         JOIN benchmark_dataset_heads h ON h.workspace_id=e.workspace_id AND h.dataset_id=b.dataset_id
         WHERE e.workspace_id=$1 AND e.created_by=$2 AND e.state='active' AND e.scope='benchmark'
           AND h.adapter_key='harbor' AND e.experiment_id LIKE 'bexp_%'
         ORDER BY e.created_at_ms,e.experiment_id`, [workspace, owner]);
      for (const head of heads) {
        const binding = await load<Binding>({ digest: head.binding_hash, path: head.binding_ref });
        if (binding.run_config.reliability) continue;
        const dataset = await load<{ public_dataset: { name: string } }>({ digest: head.dataset_hash, path: head.dataset_ref });
        const config = binding.run_config;
        const metadata = await load<{ configSnapshotJson?: string | null }>({ digest: head.metadata_hash, path: head.metadata_ref });
        const snapshot = JSON.parse(metadata.configSnapshotJson || '{}') as { agentLabel?: string; customEvaluatorSnapshots?: unknown;
          coreAssets?: { evaluators?: Record<string, { release_id?: string }> } } | null;
        const { rows } = await pool.query<Case>(
          `SELECT c.case_id,c.trace_id,j.job_id AS run_id,j.protocol_state AS run_state,j.completion_hash AS execution_hash,
            j.completion_ref AS execution_ref,selected_job.job_id AS evaluation_id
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
        const { rows: slots } = await pool.query<ResultSlot>(
          `SELECT s.case_id,s.result_id,s.evaluator_id,s.status,r.content_hash,r.artifact_ref,
             a.payload_hash AS review_hash,a.payload_ref AS review_ref
           FROM experiment_result_slots s JOIN experiment_cases c
             ON c.workspace_id=s.workspace_id AND c.experiment_id=s.experiment_id AND c.case_id=s.case_id
           LEFT JOIN result_receipts r ON r.workspace_id=s.workspace_id AND r.result_id=s.selected_result_id AND r.state<>'quarantined'
           LEFT JOIN experiment_annotations a ON a.workspace_id=s.workspace_id AND a.experiment_id=s.experiment_id
             AND a.annotation_id=s.review_id AND a.machine_result_id=r.result_id AND a.kind='review'
           WHERE s.workspace_id=$1 AND s.experiment_id=$2 AND c.state='active' AND s.evaluator_id<>'__execution__'
           ORDER BY s.case_id,s.result_id`, [workspace, head.experiment_id]);
        const byCase = new Map<string, ResultSlot[]>();
        const evaluators = new Map<string, { key: string; version: string }>();
        for (const slot of slots) {
          const current = byCase.get(slot.case_id) ?? [];
          current.push(slot);
          byCase.set(slot.case_id, current);
          if (slot.evaluator_id !== binding.adapter.evaluatorId) evaluators.set(slot.evaluator_id, { key: slot.evaluator_id,
            version: snapshot?.coreAssets?.evaluators?.[slot.evaluator_id]?.release_id ?? (slot.evaluator_id.startsWith('custom-') ? 'legacy' : '1') });
        }
        const sources = new Map(binding.cases.map(item => [item.id, item]));
        const cases: LegacyHarborCase[] = [];
        for (const row of rows) {
          const source = sources.get(row.case_id);
          if (!source) throw new Error('Legacy Case has no frozen binding.');
          const execution = row.execution_hash && row.execution_ref ? await load<{ runFacts?: { traceId?: string }; error?: { code: string; message: string } }>(
            { digest: row.execution_hash, path: row.execution_ref }) : undefined;
          const jobs = [row.run_id, row.evaluation_id].filter((id): id is string => id !== null);
          const runId = legacyId('br-', head.experiment_id, row.case_id, row.run_id ?? '');
          const evidence = jobs.length ? await readEvidence(workspace, jobs, head.experiment_id, row.case_id, runId, context, artifacts) : [];
          const { taskId, datasetVersion, metricDefinitions } = source.dataset_case.publicPayload;
          const item: LegacyHarborCase = { id: row.case_id, input: source.input, taskId, datasetVersion, metricDefinitions,
            runId: row.run_id ?? undefined, runState: row.run_state ?? undefined, traceId: execution?.runFacts?.traceId ?? row.trace_id ?? undefined,
            evaluationId: row.evaluation_id ?? undefined, failure: execution?.error,
            submissions: evidence.filter(item => item.jobId === row.run_id).map(item => item.artifact),
            evidence: evidence.filter(item => item.jobId === row.evaluation_id).map(item => item.artifact) };
          for (const slot of byCase.get(row.case_id) ?? []) {
            const packet = slot.content_hash && slot.artifact_ref ? await load<{ result: MachineResult }>(
              { digest: slot.content_hash, path: slot.artifact_ref }) : undefined;
            const storedReview = slot.review_hash && slot.review_ref
              ? await load<SavedScore>({ digest: slot.review_hash, path: slot.review_ref }) : undefined;
            const review = scoreInRange(storedReview?.humanScore) ? storedReview : undefined;
            const machine = packet?.result;
            const scored = slot.status === 'done' && scoreInRange(machine?.score);
            if (slot.evaluator_id === binding.adapter.evaluatorId) {
              Object.assign(item, { officialResultId: slot.result_id, officialCompleted: slot.status === 'done' && !!machine,
                officialReview: review, score: scored ? machine?.score : undefined, summary: machine?.summary, verdict: machine?.verdict,
                primaryMetric: machine?.primaryMetric, nativeMetrics: machine?.nativeMetrics });
              continue;
            }
            const evaluator = evaluators.get(slot.evaluator_id)!;
            const facts = { caseId: row.case_id, evaluator, evidence: { ...machine?.evidence,
              ...(machine?.summary && { summary: machine.summary }), ...(machine?.points && { points: machine.points }) } };
            (item.additional ??= []).push({ slotId: slot.result_id, review, result: scored && scoreInRange(machine?.score)
              ? { ...facts, status: 'scored', score: machine.score, minimum: 0, maximum: 100 }
              : { ...facts, status: 'unscored', reason: machine?.errorMessage || 'LEGACY_HARBOR_' + slot.status.toUpperCase() } });
          }
          cases.push(item);
        }
        if (!cases.length) continue;
        const { rows: annotations } = await pool.query<Comment>(
          `SELECT a.annotation_id,a.case_id,a.result_id,a.actor_principal_id,a.payload_hash,a.payload_ref,a.created_at_ms
           FROM experiment_annotations a WHERE a.workspace_id=$1 AND a.experiment_id=$2 AND a.kind='comment'
           AND NOT EXISTS(SELECT 1 FROM experiment_annotations gone WHERE gone.workspace_id=a.workspace_id
             AND gone.experiment_id=a.experiment_id AND gone.kind='comment_remove' AND gone.subject_id=a.annotation_id)
           ORDER BY a.created_at_ms,a.annotation_id`, [workspace, head.experiment_id]);
        const comments = [];
        for (const annotation of annotations) {
          const { body } = await load<{ body: string }>({ digest: annotation.payload_hash, path: annotation.payload_ref });
          comments.push({ id: annotation.annotation_id, body, author: resolveAuthor(annotation.actor_principal_id) ?? `legacy:${annotation.actor_principal_id}`,
            createdAt: new Date(Number(annotation.created_at_ms)).toISOString(), caseId: annotation.case_id ?? undefined,
            resultId: annotation.result_id ?? undefined });
        }
        yield { id: head.experiment_id, name: head.name, createdAt: new Date(Number(head.created_at_ms)).toISOString(), state: head.status,
          runId: head.current_run_id ?? undefined, datasetId: head.dataset_id, datasetName: dataset.public_dataset.name,
          hub: binding.dataset_source?.hub, benchmarkKey: binding.dataset_source?.benchmarkKey,
          clientId: config.clientId ?? '', platform: config.platform ?? '', agent: config.agent ?? '',
          agentLabel: typeof snapshot?.agentLabel === 'string' ? snapshot.agentLabel.trim() : undefined,
          model: config.model ?? '', timeoutSeconds: config.harborAgentTimeoutOverrideSeconds ?? 600, concurrency: config.executionConcurrency ?? 1,
          cases, comments, evaluators: [...evaluators.values()], customEvaluatorSnapshots: snapshot?.customEvaluatorSnapshots };
      }
    },
  };
}

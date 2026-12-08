import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { BenchmarkManifest } from '../interfaces/benchmark-service';
import type { DatasetValue } from '../interfaces/dataset-service';
import { harborTaskSnapshot, harborTrialArtifactName } from '../interfaces/harbor-benchmark';
import { benchmarkFingerprint } from './benchmark';
import type { NativeBenchmarkCase, NativeBenchmarkExperiment, NativeBenchmarkRecords, SavedBenchmarkArtifact } from './benchmark-native-records';

export interface LegacyHarborCase {
  id: string;
  input: string;
  taskId: string;
  datasetVersion: string;
  runId?: string;
  traceId?: string;
  score?: number;
  summary?: string;
  verdict?: string;
  runState?: string;
  evaluationId?: string;
  failure?: { code: string; message: string | null };
  submissions?: SavedBenchmarkArtifact[];
  evidence?: SavedBenchmarkArtifact[];
}

export interface LegacyHarborExperiment {
  id: string;
  name: string;
  createdAt: string;
  state: string;
  runId?: string;
  datasetId: string;
  datasetName: string;
  hub?: string;
  benchmarkKey?: string;
  clientId: string;
  platform: string;
  agent: string;
  model: string;
  timeoutSeconds: number;
  concurrency: number;
  cases: LegacyHarborCase[];
}

const isId = (value: string) => /^[A-Za-z0-9_-]{1,128}$/.test(value);
const frozenTraceId = (value?: string) => /^(?:jiuwen-)?([a-f0-9]{32})$/.exec(value ?? '')?.[1] ?? null;
export function legacyId(prefix: string, ...parts: string[]) {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
  return prefix + hash.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

export async function migrateLegacyHarborExperiment(context: WorkspaceContext,
  records: Pick<NativeBenchmarkRecords, 'create'> | undefined, source: LegacyHarborExperiment, snapshots: unknown[]) {
  if (!/^bexp_[a-f0-9]{32}$/.test(source.id) || !isId(source.datasetId) || !source.cases.length ||
    source.cases.length !== snapshots.length || source.cases.length !== new Set(source.cases.map(item => item.id)).size ||
    !source.cases.every(item => isId(item.id)) || !Number.isFinite(Date.parse(source.createdAt))) {
    throw new Error('Invalid legacy Harbor experiment: ' + source.id);
  }
  const manifest: BenchmarkManifest = {
    id: source.datasetId, name: source.datasetName, revision: '1', createdAt: source.createdAt,
    adapterKey: 'harbor', evaluatorKey: 'harbor', requiredArtifacts: [harborTrialArtifactName],
    cases: source.cases.map((item, index) => {
      const snapshot = harborTaskSnapshot(snapshots[index] as DatasetValue);
      return { id: item.id, input: item.input, externalCaseId: item.taskId, executionPayload: null, evaluationPayload:
        snapshot ? { ...snapshot, ...(source.hub && { hub: source.hub }), ...(source.benchmarkKey && { benchmarkKey: source.benchmarkKey }) } : null };
    }),
  };
  const platform = source.platform === 'jiuwenswarm' ? 'openjiuwen' : source.platform;
  const agent = platform === 'openjiuwen' ? (/^jiuwen-ee-|enterprise/.test(source.agent) ? 'jiuwenswarm-enterprise' : 'jiuwenswarm')
    : platform === 'opencode' || platform === 'xiaoo' ? platform : source.agent;
  const row: NativeBenchmarkExperiment = {
    manifest, runId: source.runId, cancelled: source.state === 'cancelled',
    experiment: { id: source.id, name: source.name, createdAt: source.createdAt, state: 'draft', plan: {
      mode: 'benchmark', dataset: { id: manifest.id, revision: manifest.revision, digest: benchmarkFingerprint(manifest) },
      adapterKey: 'harbor', evaluatorKey: 'harbor', caseIds: manifest.cases.map(item => item.id),
      clientId: source.clientId, platform, agent, model: source.model, timeoutSeconds: source.timeoutSeconds, concurrency: source.concurrency,
    } },
  };
  const cases: NativeBenchmarkCase[] = source.runId ? source.cases.map(item => {
    const score = typeof item.score === 'number' && Number.isFinite(item.score) && item.score >= 0 && item.score <= 100 ? item.score : null;
    const outcome = item.verdict === 'pass' || item.verdict === 'warn' || item.verdict === 'fail' ? item.verdict : null;
    const cancelled = row.cancelled || item.runState === 'cancelled';
    return { result: {
      caseId: item.id, externalCaseId: item.taskId, score, outcome, summary: item.summary ?? null,
      runStatus: score !== null ? 'evaluated' : cancelled ? 'cancelled' : item.evaluationId ? 'evaluation_failed' : 'execution_failed',
      primaryMetric: null, nativeMetrics: null, execution: {
        runId: legacyId('br-', source.id, item.id, item.runId ?? ''),
        submissionSource: 'legacy', traceId: frozenTraceId(item.traceId),
      }, submissions: item.submissions?.map(item => item.descriptor) ?? [],
      evaluation: item.evaluationId ? { evaluationId: legacyId('be-', source.id, item.id, item.evaluationId), status: score !== null ? 'completed' : 'failed' } : null,
      evidenceArtifacts: item.evidence?.map(item => item.descriptor) ?? [], failure: item.failure ?? (score !== null || cancelled ? null :
        { code: 'HARBOR_LEGACY_RUN_INCOMPLETE', message: 'No completed score was retained for the legacy Case.' }),
    }, executionArtifacts: item.submissions ?? [], evaluationArtifacts: item.evidence ?? [], availableAt: Date.parse(source.createdAt) };
  }) : [];
  if (records) await records.create(context, row, 'legacy-harbor:' + source.id, benchmarkFingerprint([row, cases]), cases);
  return { experimentId: source.id, cases: manifest.cases.length, missingSnapshots: manifest.cases.filter(item => !item.evaluationPayload).length };
}

import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import { benchmarkFingerprint } from '../../packages/core/evaluation/application/benchmark';
import type { BenchmarkManifest } from '../../packages/core/evaluation/interfaces/benchmark-service';
import { legacyId, type LegacyHarborExperiment } from '../../packages/core/evaluation/application/legacy-harbor-history';
import type { NativeBenchmarkCase, NativeBenchmarkExperiment, NativeBenchmarkRecords } from '../../packages/core/evaluation/interfaces/internal/benchmark-native-records';

export function expectedCaseDigest(source: LegacyHarborExperiment) {
  return benchmarkFingerprint(source.cases.map(c => [c.id,c.input,c.taskId,legacyId('br-',source.id,c.id,c.runId ?? ''),
    c.officialCompleted ? 'evaluated' : c.evaluationId ? 'evaluation_failed' : 'execution_failed',
    c.score ?? null,c.verdict ?? null,c.summary ?? null,c.primaryMetric ?? null,c.nativeMetrics ?? null])
    .sort((a,b) => String(a[0]).localeCompare(String(b[0]))));
}

export async function verifyCaseDigest(context: WorkspaceContext, records: NativeBenchmarkRecords, id: string,
  saved: NativeBenchmarkExperiment, digest: string, nativeDigest?: string) {
  const questions = new Map(saved.manifest.cases.map(c => [c.id,c.input]));
  const cases = await records.listCases(context,id);
  if (nativeDigest && nativeResultsDigest(cases) !== nativeDigest) throw Error('Native Benchmark result or attachment reference differs');
  const rows = cases.filter(c => !c.superseded).map(({result:c}) =>
    [c.caseId,questions.get(c.caseId),c.externalCaseId,c.execution.runId,c.runStatus,c.score,c.outcome,c.summary,c.primaryMetric,c.nativeMetrics])
    .sort((a,b) => String(a[0]).localeCompare(String(b[0])));
  if (benchmarkFingerprint(rows) !== digest) throw Error('Historical case inputs or results differ');
}

function nativeResultsDigest(cases: readonly NativeBenchmarkCase[]) {
  return benchmarkFingerprint([...cases].sort((a,b) => a.result.execution.runId.localeCompare(b.result.execution.runId)));
}

export async function saveCompletedBenchmark(context: WorkspaceContext, records: Pick<NativeBenchmarkRecords, 'create' | 'created'>,
  source: LegacyHarborExperiment, manifest: BenchmarkManifest) {
  if (manifest.adapterKey === 'harbor' || source.state !== 'done') throw Error('Expected a completed generic benchmark');
  const cases: NativeBenchmarkCase[] = source.cases.map(item => {
    const runId = legacyId('br-', source.id, item.id, item.runId ?? '');
    const evaluation = item.evaluationId ?? (item.officialCompleted ? item.officialResultId : undefined);
    const evaluationId = evaluation && legacyId('be-', source.id, item.id, evaluation);
    const score = item.score ?? null;
    if (score !== null && (!Number.isFinite(score) || score < 0 || score > 100)) throw Error('Invalid historical score');
    const verdict = item.verdict;
    if (verdict != null && verdict !== 'pass' && verdict !== 'fail' && verdict !== 'warn' && verdict !== 'unknown')
      throw Error('Invalid historical verdict');
    return { availableAt: Date.parse(source.createdAt), executionArtifacts: item.submissions ?? [],
      evaluationArtifacts: item.evidence ?? [], result: { caseId: item.id, externalCaseId: item.taskId,
        runStatus: item.officialCompleted ? 'evaluated' : evaluation ? 'evaluation_failed' : 'execution_failed',
        score, outcome: verdict ?? null, summary: item.summary ?? null, primaryMetric: item.primaryMetric ?? null,
        nativeMetrics: item.nativeMetrics ?? null, failure: item.failure ?? null,
        execution: { runId, submissionSource: 'legacy', traceId: null },
        evaluation: evaluationId ? { evaluationId, status: item.officialCompleted ? 'completed' : 'failed' } : null,
        submissions: (item.submissions ?? []).map(x => x.descriptor), evidenceArtifacts: (item.evidence ?? []).map(x => x.descriptor) } };
  });
  const row: NativeBenchmarkExperiment = { manifest, legacyHistoryVersion: 2, runId: source.runId,
    experiment: { id: source.id, name: source.name, createdAt: source.createdAt, state: 'completed', plan: {
      mode: 'benchmark', dataset: {id: manifest.id, revision: manifest.revision, digest: benchmarkFingerprint(manifest)},
      adapterKey: manifest.adapterKey, evaluatorKey: manifest.evaluatorKey, caseIds: manifest.cases.map(c => c.id),
      clientId: source.clientId, platform: source.platform, agent: source.agent, model: source.model,
      timeoutSeconds: source.timeoutSeconds, concurrency: source.concurrency } } };
  const key = 'witty-benchmark:' + source.id;
  const digest = benchmarkFingerprint([row, cases]);
  if (!await records.created?.(context, key, digest)) {
    try {
      await records.create(context, row, key, digest, cases);
    } catch (error) {
      // A concurrent import can win both the primary key and the creation key.
      const code = (error as { definition?: { code?: string } })?.definition?.code;
      if (code !== 'STORAGE_WRITE_CONFLICT' || !await records.created?.(context, key, digest)) throw error;
    }
  }
  return { experimentId: source.id, cases: cases.length,
    nativeDigest: benchmarkFingerprint([row.experiment, row.manifest, row.runId]), nativeCaseDigest: nativeResultsDigest(cases) };
}

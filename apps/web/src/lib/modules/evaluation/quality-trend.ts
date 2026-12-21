import type { QualityReport, QualityTrendBucket, TimeRange } from '../../api/modules/evaluation/evaluation-insights';

export type QualityTrendMetric = 'composite' | 'process' | 'cost';

const bucketLengths = { hour: 3_600_000, day: 86_400_000, week: 604_800_000 };

export function qualityBucketRange(bucket: string, granularity: QualityReport['trend']['granularity'], report: TimeRange) {
  const start = Date.parse(bucket);
  const from = Math.max(start, Date.parse(report.from));
  const to = Math.min(start + bucketLengths[granularity], Date.parse(report.to));
  if (!(from < to)) return undefined;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

export function qualityTrendScore(bucket: QualityTrendBucket, metric: QualityTrendMetric) {
  if (bucket.n_traces <= 0) return undefined;
  const value = metric === 'composite' ? bucket.composite : bucket.ratios?.[metric === 'process' ? 'toolCorrect' : 'cost'];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function qualityTrendSegments(buckets: readonly QualityTrendBucket[], metric: QualityTrendMetric) {
  const segments: { index: number; score: number }[][] = [];
  let segment: { index: number; score: number }[] = [];
  for (const [index, bucket] of buckets.entries()) {
    const score = qualityTrendScore(bucket, metric);
    if (score === undefined) {
      if (segment.length) segments.push(segment);
      segment = [];
      continue;
    }
    segment.push({ index, score });
  }
  if (segment.length) segments.push(segment);
  return segments;
}

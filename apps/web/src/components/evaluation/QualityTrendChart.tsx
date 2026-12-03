'use client';

import { useState } from 'react';
import type { QualityReport, QualityTrendBucket } from '@/lib/api/evaluation-insights';
import { qualityTrendSegments, type QualityTrendMetric } from '@/lib/quality-trend';
import { useI18n } from '@/i18n/provider';
import { formatMetric } from './InsightReadState';

const copy = 'evaluation.qualityInsights.';
const metrics = ['composite', 'process', 'cost'] as const;
const colors = {
  composite: 'var(--primary)', process: 'var(--success)', cost: 'var(--foreground-secondary)',
};

export function QualityTrendChart({ trend, selected, onSelect }: {
  trend: QualityReport['trend'];
  selected?: string;
  onSelect: (bucket: QualityTrendBucket) => void;
}) {
  const { t, localeTag } = useI18n();
  const [visible, setVisible] = useState<Record<QualityTrendMetric, boolean>>({ composite: true, process: false, cost: true });
  const { buckets, granularity } = trend;
  const names = { composite: t(copy + 'overallScore'), process: t(copy + 'process'), cost: t(copy + 'cost') };
  const series = metrics.map(metric => ({ metric, segments: qualityTrendSegments(buckets, metric) })).filter(item => item.segments.length);
  const maxCount = Math.max(1, ...buckets.map(item => item.n_traces));
  const x = (index: number) => (index + 0.5) * 100 / buckets.length;
  const y = (score: number) => 96 - Math.min(100, Math.max(0, score)) * 0.92;
  const time = (value: string) => new Date(value).toLocaleString(localeTag, granularity === 'hour'
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric' });
  if (!series.length) return <p className="text-sm text-foreground-muted">{t(copy + 'noTrendDataYet')}</p>;

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      {series.map(({ metric }) => <button key={metric} type="button" aria-pressed={visible[metric]}
        className={'ai-btn-s inline-flex items-center gap-2 ' + (visible[metric] ? '' : 'opacity-50')}
        onClick={() => setVisible(previous => ({ ...previous, [metric]: !previous[metric] }))}>
        <span className="inline-block h-0.5 w-3" style={{ background: colors[metric] }} aria-hidden="true" />{names[metric]}
      </button>)}
      <span className="text-xs text-foreground-muted">{t(copy + 'selectTrendBucket')}</span>
    </div>
    <div className="overflow-auto">
      <div className="relative mx-1 pt-1" style={{ minWidth: Math.max(300, buckets.length * 30) }}>
        <div className="relative ml-8 h-52">
          <ol className="pointer-events-none absolute inset-y-0 -left-8 flex flex-col justify-between text-[10px] text-foreground-muted" aria-hidden="true">
            {[100, 75, 50, 25, 0].map(score => <li key={score}>{score}</li>)}
          </ol>
          <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {[0, 25, 50, 75, 100].map(score => <line key={score} x1="0" x2="100" y1={y(score)} y2={y(score)}
              style={{ stroke: 'var(--border)' }} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />)}
            {series.filter(({ metric }) => visible[metric]).flatMap(({ metric, segments }) => segments.filter(points => points.length > 1)
              .map(points => <polyline key={metric + points[0].index}
                points={points.map(point => x(point.index) + ',' + y(point.score)).join(' ')} fill="none"
                stroke={colors[metric]} strokeWidth={2} strokeDasharray={metric === 'cost' ? '5 4' : undefined} vectorEffect="non-scaling-stroke" />))}
          </svg>
          {series.filter(({ metric }) => visible[metric]).flatMap(({ metric, segments }) => segments.flat()
            .map(point => <span key={metric + point.index} aria-hidden="true"
              className="pointer-events-none absolute z-10 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ left: x(point.index) + '%', top: y(point.score) + '%', background: colors[metric] }} />))}
          <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}>
            {buckets.map(point => {
              const samples = t(copy + 'tracesScoreErrors', {
                traces: point.n_traces, value2: formatMetric(point.composite, undefined, localeTag), errorCount: point.errorCount,
                value4: point.lowConfidence ? t(copy + 'insufficientSamples') : '',
              });
              const latency = point.percentiles?.latency?.p95;
              const label = [time(point.bucket_ts), samples,
                ...(typeof latency === 'number' ? [t(copy + 'p95Latency', { value: formatMetric(latency, ' ms', localeTag) })] : []),
                ...(point.anomaly ? [t(copy + 'statusAbnormal')] : [])].join(' · ');
              const current = selected === point.bucket_ts;
              return <button key={point.bucket_ts} type="button" aria-label={label} title={label}
                aria-pressed={current} disabled={!point.n_traces} onClick={() => onSelect(point)}
                className={'relative flex items-end justify-center focus-visible:outline-primary disabled:cursor-default ' +
                  (current ? 'bg-primary-subtle/60' : 'enabled:hover:bg-primary-subtle/40')}>
                <span aria-hidden="true" className={'w-[42%] rounded-t ' + (point.anomaly ? 'bg-error/30' : 'bg-border')}
                  style={{ height: 30 * point.n_traces / maxCount + '%' }} />
              </button>;
            })}
          </div>
        </div>
        <div className="relative ml-8 mt-1 h-9 text-[10px] text-foreground-muted" aria-hidden="true">
          {buckets.map((point, index) => index % Math.max(1, Math.ceil(buckets.length / 6)) === 0 && <span key={point.bucket_ts}
            className="absolute -translate-x-1/2 text-center leading-tight" style={{ left: x(index) + '%' }}>{time(point.bucket_ts)}</span>)}
        </div>
      </div>
    </div>
  </div>;
}

/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import { useId, useState } from 'react';
import type { QualityReport, QualityTrendBucket } from '@/lib/api/modules/evaluation/evaluation-insights';
import { qualityTrendScore, qualityTrendSegments, type QualityTrendMetric } from '@/lib/modules/evaluation/quality-trend';
import { useI18n } from '@/i18n/provider';
import { formatMetric } from '../../shared/feedback/InsightReadState';

const copy = 'evaluation.qualityInsights.';
const trendCopy = copy + 'trendPanel.';
const metrics = ['composite', 'process', 'cost'] as const;
const colors = { composite: 'var(--primary)', process: 'var(--success)', cost: 'var(--warning)' };
export type QualityTrendVisibility = Record<QualityTrendMetric, boolean>;

export function QualityTrendLegend({ visible, toggle }: { visible: QualityTrendVisibility; toggle(metric: QualityTrendMetric): void }) {
  const { t } = useI18n();
  return <div className="flex flex-wrap gap-1.5" role="group" aria-label={t(trendCopy + 'legend')}>
    {metrics.map(metric => <button key={metric} type="button" aria-pressed={visible[metric]}
      className={'ai-btn-s inline-flex items-center gap-1 ' + (visible[metric] ? '' : 'border-dashed text-foreground-muted')}
      onClick={() => toggle(metric)}>
      <span className="inline-block h-0.5 w-3 rounded" style={{ background: colors[metric] }} aria-hidden="true" />
      {t(trendCopy + metric)}
    </button>)}
  </div>;
}

export function QualityTrendChart({ trend, visible, selected, onSelect }: {
  trend: QualityReport['trend'];
  visible: QualityTrendVisibility;
  selected?: string;
  onSelect: (bucket: QualityTrendBucket) => void;
}) {
  const { t, localeTag } = useI18n();
  const tipId = useId();
  const [activePoint, setActivePoint] = useState<number>();
  const { buckets, granularity } = trend;
  const point = activePoint === undefined ? undefined : buckets[activePoint];
  const series = metrics.filter(metric => visible[metric])
    .map(metric => ({ metric, segments: qualityTrendSegments(buckets, metric) }));
  const maxCount = Math.max(1, ...buckets.map(item => item.n_traces));
  const x = (index: number) => (index + 0.5) * 100 / buckets.length;
  const y = (score: number) => 96 - Math.min(100, Math.max(0, score)) * 0.92;
  const time = (value: string) => new Date(value).toLocaleString(localeTag, granularity === 'hour'
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric' });
  if (!buckets.some(bucket => bucket.n_traces > 0)) return <p className="py-8 text-center text-sm text-foreground-muted">{t(copy + 'noTrendDataYet')}</p>;

  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-foreground-muted">
      <strong className="font-semibold text-foreground-secondary">{t(trendCopy + granularity)}</strong>
      <span>{t(trendCopy + 'bucketCount', { count: buckets.length.toLocaleString(localeTag) })}</span>
      <span>{t(trendCopy + 'volume')}</span>
      <span className="text-primary">{t(copy + 'selectTrendBucket')}</span>
    </div>
    <div className="overflow-x-auto">
      <div className="relative mx-1 pt-1" style={{ minWidth: Math.max(300, buckets.length * 30) }}>
        <div className="relative ml-8 h-60">
          <ol className="pointer-events-none absolute inset-y-0 -left-8 flex flex-col justify-between text-[10px] text-foreground-muted" aria-hidden="true">
            {[100, 75, 50, 25, 0].map(score => <li key={score}>{score}</li>)}
          </ol>
          <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {[0, 25, 50, 75, 100].map(score => <line key={score} x1="0" x2="100" y1={y(score)} y2={y(score)}
              style={{ stroke: 'var(--border)' }} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />)}
            {series.flatMap(({ metric, segments }) => segments.filter(points => points.length > 1)
              .map(points => <polyline key={metric + points[0].index}
                points={points.map(point => x(point.index) + ',' + y(point.score)).join(' ')} fill="none"
                stroke={colors[metric]} strokeWidth={2} strokeDasharray={metric === 'cost' ? '5 4' : undefined} vectorEffect="non-scaling-stroke" />))}
            <line x1="0" x2="100" y1={y(85)} y2={y(85)} stroke="var(--primary)" opacity={0.4} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          </svg>
          {series.flatMap(({ metric, segments }) => segments.flat().map(sample =>
            <span key={metric + sample.index} aria-hidden="true"
              className="pointer-events-none absolute z-10 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ left: x(sample.index) + '%', top: y(sample.score) + '%', background: colors[metric] }} />))}
          <div className="absolute inset-0 grid" style={{ gridTemplateColumns: 'repeat(' + buckets.length + ', minmax(0, 1fr))' }}>
            {buckets.map((bucket, index) => {
              const summary = t(copy + 'tracesScoreErrors', {
                traces: bucket.n_traces, value2: bucket.n_traces ? formatMetric(bucket.composite, undefined, localeTag) : '—',
                errorCount: bucket.errorCount, value4: bucket.lowConfidence ? t(copy + 'insufficientSamples') : '',
              });
              const label = [time(bucket.bucket_ts), summary, bucket.anomaly && t(trendCopy + 'anomaly')].filter(Boolean).join(' · ');
              const current = selected === bucket.bucket_ts;
              return <button key={bucket.bucket_ts} type="button" data-quality-bucket={bucket.bucket_ts} aria-label={label}
                aria-describedby={activePoint === index ? tipId : undefined} title={label} aria-pressed={current} disabled={!bucket.n_traces}
                onMouseEnter={() => setActivePoint(index)} onMouseLeave={() => setActivePoint(undefined)}
                onFocus={() => setActivePoint(index)} onBlur={() => setActivePoint(undefined)} onClick={() => onSelect(bucket)}
                className={'relative flex items-end justify-center focus-visible:outline-primary disabled:cursor-default ' +
                  (current ? 'bg-primary-subtle/60' : 'enabled:hover:bg-primary-subtle/40')}>
                <span aria-hidden="true" className={'w-[42%] rounded-t ' + (bucket.anomaly ? 'bg-error/30' : 'bg-border')}
                  style={{ height: 30 * bucket.n_traces / maxCount + '%' }} />
              </button>;
            })}
          </div>
          {point && activePoint !== undefined && <div id={tipId} role="tooltip"
            className="pointer-events-none absolute top-2 z-20 w-44 -translate-x-1/2 space-y-1 rounded-lg border border-border bg-card p-2 text-[11px] shadow-lg"
            style={{ left: 'clamp(5.5rem, ' + x(activePoint) + '%, calc(100% - 5.5rem))' }}>
            <p className="font-semibold">{time(point.bucket_ts)}</p>
            {point.anomaly && <p className="font-semibold text-error">{t(trendCopy + 'anomaly')}</p>}
            {metrics.filter(metric => visible[metric]).map(metric => {
              const value = qualityTrendScore(point, metric);
              return <p className="flex items-center justify-between gap-2 text-foreground-secondary" key={metric}>
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-sm" aria-hidden style={{ background: colors[metric] }} />{t(trendCopy + metric)}
                </span>
                <span className="font-semibold">{value === undefined ? 'N/A' : formatMetric(value, undefined, localeTag)}</span>
              </p>;
            })}
            <p className="border-t border-border pt-1 text-foreground-muted">
              {t(trendCopy + 'sample', { count: point.n_traces.toLocaleString(localeTag) })}
              {point.lowConfidence && t(copy + 'insufficientSamples')}
            </p>
            {point.percentiles?.latency && <p className="text-foreground-muted">{t(copy + 'p95Latency', {
              value: formatMetric(point.percentiles.latency.p95, ' ms', localeTag),
            })}</p>}
          </div>}
        </div>
        <div className="relative ml-8 mt-1 h-8 text-[10px] text-foreground-muted" aria-hidden="true">
          {buckets.map((point, index) => index % Math.max(1, Math.ceil(buckets.length / 6)) === 0 && <span key={point.bucket_ts}
            className="absolute -translate-x-1/2 text-center leading-tight" style={{ left: x(index) + '%' }}>{time(point.bucket_ts)}</span>)}
        </div>
      </div>
    </div>
  </div>;
}

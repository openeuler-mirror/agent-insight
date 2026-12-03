'use client';

import { useMemo, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import { metricChartData, type MetricChartPoint } from '@/lib/observation/metric-chart';

type MetricColor = 'primary' | 'success' | 'warning' | 'error' | 'foreground-muted';
export type ObservationChartSeries = {
  key: string; label: string; color: MetricColor; bar?: boolean;
};

const gridLines = [0, 25, 50, 75, 100];
const plotX = (position: number) => 5 + .9 * position;

export function ObservationMetricChart({ title, points, series, ceiling, reference, format, onPointSelect }: {
  title: string;
  points: readonly MetricChartPoint[];
  series: readonly ObservationChartSeries[];
  ceiling?: number;
  reference?: { value: number; label: string };
  format?: (value: number) => string;
  onPointSelect?: (point: MetricChartPoint) => void;
}) {
  const { t, localeTag } = useI18n();
  const [hidden, setHidden] = useState<string[]>([]);
  const [focused, setFocused] = useState<number>();
  const [hovered, setHovered] = useState<number>();
  const active = useMemo(() => series.filter(item => !hidden.includes(item.key)), [series, hidden]);
  const data = useMemo(() => metricChartData(points, active, Math.max(ceiling ?? 0, reference?.value ?? 0)), [points, active, ceiling, reference?.value]);
  const picked = data.points[Math.min(hovered ?? focused ?? -1, data.points.length - 1)];
  const display = format ?? ((value: number) => value.toLocaleString(localeTag, { maximumFractionDigits: 3 }));
  const hasValues = data.series.some(item => item.segments.length > 0);
  const barWidth = Math.min(8, 55 / Math.max(1, points.length));
  const ticks = [...new Set([0, Math.floor((data.points.length - 1) / 2), data.points.length - 1])].filter(index => index >= 0);

  return <section className="min-w-0 space-y-2 rounded-md border border-border p-4">
    <h3 className="text-sm font-semibold">{title}</h3>
    {series.length > 1 && <div className="flex flex-wrap gap-2">
      {series.map(item => <button type="button" key={item.key} aria-pressed={!hidden.includes(item.key)}
        title={item.label} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs aria-pressed:bg-background-secondary aria-pressed:text-foreground text-foreground-muted"
        onClick={() => setHidden(current => current.includes(item.key) ? current.filter(key => key !== item.key) : [...current, item.key])}>
        <span className="h-2 w-2 rounded-sm" style={{ background: 'var(--' + item.color + ')' }} aria-hidden="true" />{item.label}
      </button>)}
    </div>}
    {!hasValues ? <p className="text-sm text-foreground-muted">{t('observation.metric-chart.no-data')}</p> :
      <div className="flex gap-1">
        <div className="flex h-40 shrink-0 flex-col justify-between text-right text-xs text-foreground-muted" aria-hidden="true">
          {gridLines.map(y => <span key={y}>{display(data.yMax * (1 - y / 100))}</span>)}
        </div>
        <div className="min-w-0 flex-1">
          <div role="group" aria-label={title} aria-keyshortcuts={onPointSelect ? 'ArrowLeft ArrowRight Home End Escape Enter' : 'ArrowLeft ArrowRight Home End Escape'}
            tabIndex={0} className="h-40 rounded outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary"
            onFocus={() => setFocused(index => index ?? data.points.length - 1)}
            onBlur={() => setHovered(undefined)}
            onPointerLeave={() => setHovered(undefined)}
            onPointerMove={event => {
              const box = event.currentTarget.getBoundingClientRect();
              setHovered(data.nearestIndex(((event.clientX - box.left) / box.width * 100 - 5) / .9));
            }}
            onClick={onPointSelect ? event => {
              const box = event.currentTarget.getBoundingClientRect();
              const point = data.points[data.nearestIndex(((event.clientX - box.left) / box.width * 100 - 5) / .9)];
              if (point) onPointSelect(point);
            } : undefined}
            onPointerDown={event => {
              const box = event.currentTarget.getBoundingClientRect();
              setFocused(data.nearestIndex(((event.clientX - box.left) / box.width * 100 - 5) / .9));
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && picked && onPointSelect) {
                event.preventDefault();
                onPointSelect(picked);
                return;
              }
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
              event.preventDefault();
              setHovered(undefined);
              if (event.key === 'Escape') setFocused(undefined);
              else if (event.key === 'Home') setFocused(0);
              else if (event.key === 'End') setFocused(data.points.length - 1);
              else {
                const delta = event.key === 'ArrowLeft' ? -1 : 1;
                setFocused(index => Math.max(0, Math.min((index ?? data.points.length - 1) + delta, data.points.length - 1)));
              }
            }}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full overflow-visible" aria-hidden="true">
              {gridLines.map(y => <line key={y} x1="0" y1={y} x2="100" y2={y} stroke="var(--border)" vectorEffect="non-scaling-stroke" />)}
              {reference && <line x1="0" x2="100" y1={100 - reference.value / data.yMax * 100} y2={100 - reference.value / data.yMax * 100}
                stroke="var(--warning)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
              {data.series.map((item, index) => {
                const color = 'var(--' + active[index].color + ')';
                return item.segments.map((segment, segmentIndex) => item.bar ?
                  <g key={item.key + '-' + segmentIndex} fill={color}>
                    {segment.map((point, pointIndex) => <rect key={pointIndex} x={plotX(point.x) - barWidth / 2} width={barWidth} y={point.y} height={point.y0 - point.y} />)}
                  </g> : segment.length === 1 ?
                    <line key={item.key + '-' + segmentIndex} x1={plotX(segment[0].x) - .5} x2={plotX(segment[0].x) + .5}
                      y1={segment[0].y} y2={segment[0].y} stroke={color} strokeWidth="3" vectorEffect="non-scaling-stroke" /> :
                    <polyline key={item.key + '-' + segmentIndex} points={segment.map(point => plotX(point.x) + ',' + point.y).join(' ')}
                      fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />);
              })}
              {picked && <line x1={plotX(picked.x)} x2={plotX(picked.x)} y1="0" y2="100" stroke="var(--foreground-muted)"
                strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
            </svg>
          </div>
          <div aria-hidden="true" className="mt-1 flex justify-between gap-2 overflow-hidden whitespace-nowrap text-xs text-foreground-muted">
            {ticks.map(index => <span key={index}>{data.points[index].label}</span>)}
          </div>
        </div>
      </div>}
    {reference && hasValues && <p className="text-xs text-foreground-muted">{reference.label}</p>}
    <output className="block min-h-8 text-xs tabular-nums text-foreground-muted" aria-live="polite">
      {picked && hasValues && <>
        <span className="font-medium">{picked.label}</span>
        {active.map(item => {
          const value = picked.values[item.key];
          return <span className="ml-3" key={item.key}>{item.label} {typeof value === 'number' && Number.isFinite(value) ? display(value) : '—'}</span>;
        })}
      </>}
    </output>
  </section>;
}

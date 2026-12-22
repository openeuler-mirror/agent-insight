'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import { metricChartData, type MetricChartPoint } from '@/lib/modules/observation/metric-chart';

type MetricColor = 'primary' | 'success' | 'warning' | 'error' | 'foreground-muted';
export type ObservationChartSeries = {
  key: string; label: string; color: MetricColor; bar?: boolean; axis?: 'left' | 'right';
};
export type ObservationCategoryMark = { at: number; label: string; color: MetricColor };
type PointPresentation = {
  plotHeight: number;
  renderDetails: (point: MetricChartPoint) => ReactNode;
  markerColor: (point: MetricChartPoint, series: ObservationChartSeries) => MetricColor;
  markerLink?: (point: MetricChartPoint) => { href: string; label: string } | undefined;
};

const gridLines = [0, 25, 50, 75, 100];
const plotX = (position: number) => 5 + .9 * position;

export function ObservationMetricChart({ title, points, series, ceiling, reference, format, formatRight, integerLeftTicks, onPointSelect, pointPresentation,
  description, categoryMarks }: {
  title: string;
  points: readonly MetricChartPoint[];
  series: readonly ObservationChartSeries[];
  ceiling?: number;
  reference?: { value: number; label: string };
  format?: (value: number) => string;
  formatRight?: (value: number) => string;
  integerLeftTicks?: boolean;
  onPointSelect?: (point: MetricChartPoint) => void;
  pointPresentation?: PointPresentation;
  description?: string;
  categoryMarks?: readonly ObservationCategoryMark[];
}) {
  const { t, localeTag } = useI18n();
  const [hidden, setHidden] = useState<string[]>([]);
  const [focused, setFocused] = useState<number>();
  const [hovered, setHovered] = useState<number>();
  const active = useMemo(() => series.filter(item => !hidden.includes(item.key)), [series, hidden]);
  const data = useMemo(() => metricChartData(points, active, Math.max(ceiling ?? 0, reference?.value ?? 0)), [points, active, ceiling, reference?.value]);
  const picked = data.points[Math.min(hovered ?? focused ?? -1, data.points.length - 1)];
  const display = format ?? ((value: number) => value.toLocaleString(localeTag, { maximumFractionDigits: 3 }));
  const rightDisplay = formatRight ?? display;
  const hasValues = data.series.some(item => item.segments.length > 0);
  const barWidth = Math.min(8, 55 / Math.max(1, points.length));
  const ticks = [...new Set([0, Math.floor((data.points.length - 1) / 2), data.points.length - 1])].filter(index => index >= 0);
  const marked = categoryMarks?.flatMap(mark => {
    const point = data.points.find(item => item.at === mark.at);
    return point ? [{ ...mark, bucket: point.label, x: plotX(point.x) }] : [];
  });
  const pickedMark = picked && marked?.find(mark => mark.at === picked.at);

  return <section className={pointPresentation ? 'min-w-0' : 'min-w-0 space-y-2 rounded-md border border-border p-4'}>
    {!pointPresentation && <h3 className="text-sm font-semibold">{title}</h3>}
    {description && <p className="text-xs text-foreground-muted">{description}</p>}
    {series.length > 1 && <div className="flex flex-wrap gap-2">
      {series.map(item => <button type="button" key={item.key} aria-pressed={!hidden.includes(item.key)}
        title={item.label} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs aria-pressed:bg-background-secondary aria-pressed:text-foreground text-foreground-muted"
        onClick={() => setHidden(current => current.includes(item.key) ? current.filter(key => key !== item.key) : [...current, item.key])}>
        <span className="h-2 w-2 rounded-sm" style={{ background: 'var(--' + item.color + ')' }} aria-hidden="true" />{item.label}
      </button>)}
    </div>}
    {!hasValues ? <p className="text-sm text-foreground-muted">{t('observation.metric-chart.no-data')}</p> :
      <div className="flex gap-1">
        {active.some(item => item.axis !== 'right') && <ChartAxis side="left" max={data.yMax} format={display}
          integers={integerLeftTicks} height={pointPresentation?.plotHeight} />}
        <div className="min-w-0 flex-1">
          <div role="group" aria-label={title} aria-keyshortcuts={onPointSelect || pointPresentation?.markerLink ? 'ArrowLeft ArrowRight Home End Escape Enter' : 'ArrowLeft ArrowRight Home End Escape'}
            tabIndex={0} className="relative h-40 rounded outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary"
            style={{ height: pointPresentation?.plotHeight }}
            onFocus={event => {
              if (event.target === event.currentTarget) setFocused(index => index ?? data.points.length - 1);
            }}
            onBlur={() => {
              setHovered(undefined);
              if (pointPresentation) setFocused(undefined);
            }}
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
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter' && picked) {
                const link = pointPresentation?.markerLink?.(picked);
                if (onPointSelect || link) event.preventDefault();
                if (onPointSelect) onPointSelect(picked);
                else if (link) window.open(link.href, '_blank', 'noopener,noreferrer');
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
              {marked?.map(mark => <line key={mark.at} x1={mark.x} x2={mark.x} y1="0" y2="100"
                stroke={'var(--' + mark.color + ')'} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />)}
              {picked && <line x1={plotX(picked.x)} x2={plotX(picked.x)} y1="0" y2="100" stroke="var(--foreground-muted)"
                strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
            </svg>
            {marked?.map(mark => <span key={mark.at} aria-hidden="true" data-category-mark={mark.bucket}
              className="pointer-events-none absolute top-1 -translate-x-1/2 whitespace-nowrap rounded bg-background px-1 text-xs font-medium"
              style={{ left: `clamp(2.25rem, ${mark.x}%, calc(100% - 2.25rem))`, color: 'var(--' + mark.color + ')' }}>{mark.label}</span>)}
            {pointPresentation && <>
              {active.filter(item => !item.bar).map(item => {
                const maximum = item.axis === 'right' ? data.rightYMax ?? 1 : data.yMax;
                return data.points.map((point, index) => {
                  const value = point.values[item.key];
                  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
                  const key = item.key + '-' + point.at;
                  const placement = { left: plotX(point.x) + '%', top: (100 - value / maximum * 100) + '%' };
                  const link = pointPresentation.markerLink?.(point);
                  const dot = <span aria-hidden data-chart-marker={point.at}
                    className={`block rounded-full border border-card ${point === picked ? 'size-3' : 'size-2'}`}
                    style={{ backgroundColor: 'var(--' + pointPresentation.markerColor(point, item) + ')' }} />;
                  return link
                    ? <a key={key} href={link.href} target="_blank" rel="noopener noreferrer" aria-label={link.label}
                      className="absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-primary"
                      style={placement} onFocus={() => setFocused(index)}>{dot}</a>
                    : <span key={key} aria-hidden className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                      style={placement}>{dot}</span>;
                });
              })}
              <output aria-live="polite" aria-atomic="true"
                className="pointer-events-none absolute top-2 z-10 w-max max-w-[min(16rem,100%)]"
                style={{ left: picked ? `clamp(0px, ${plotX(picked.x)}%, calc(100% - min(16rem, 100%)))` : undefined }}>
                {picked && pointPresentation.renderDetails(picked)}
              </output>
            </>}
          </div>
          <div aria-hidden="true" className="mt-1 flex justify-between gap-2 overflow-hidden whitespace-nowrap text-xs text-foreground-muted">
            {ticks.map(index => <span key={index}>{data.points[index].label}</span>)}
          </div>
        </div>
        {data.rightYMax !== undefined && <ChartAxis side="right" max={data.rightYMax} format={rightDisplay}
          height={pointPresentation?.plotHeight} />}
      </div>}
    {reference && hasValues && <p className="text-xs text-foreground-muted">{reference.label}</p>}
    {!pointPresentation && <output className="block min-h-8 text-xs tabular-nums text-foreground-muted" aria-live="polite">
      {picked && hasValues && <>
        <span className="font-medium">{picked.label}</span>
        {pickedMark && <span className="ml-2">{pickedMark.label}</span>}
        {active.map(item => {
          const value = picked.values[item.key];
          return <span className="ml-3" key={item.key}>{item.label} {typeof value === 'number' && Number.isFinite(value) ? (item.axis === 'right' ? rightDisplay : display)(value) : '—'}</span>;
        })}
      </>}
    </output>}
  </section>;
}

function ChartAxis({ side, max, format, integers, height }: {
  side: 'left' | 'right'; max: number; format: (value: number) => string; integers?: boolean; height?: number;
}) {
  return <div className="flex h-40 shrink-0 flex-col justify-between text-right text-xs text-foreground-muted"
    data-chart-axis={side} aria-hidden="true" style={{ height }}>
    {gridLines.map(y => {
      const value = max * (1 - y / 100);
      return <span key={y}>{integers && !Number.isInteger(value) ? ' ' : format(value)}</span>;
    })}
  </div>;
}

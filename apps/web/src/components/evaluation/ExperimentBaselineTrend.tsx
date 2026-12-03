'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { ExperimentBaselinePoint } from '@/lib/api/evaluation';
import { useI18n } from '@/i18n/provider';

const steps = [0, .25, .5, .75, 1];

export function ExperimentBaselineTrend({ points }: { points: ExperimentBaselinePoint[] }) {
  const { t, localeTag } = useI18n();
  const [limit, setLimit] = useState(10);
  const [selectedId, setSelectedId] = useState<string>();
  const shown = points.slice(-limit);
  const selected = shown.find(point => point.experimentId === selectedId) ?? shown.at(-1);
  if (!selected) return null;
  const previous = points[points.indexOf(selected) - 1];
  const min = Math.min(0, ...shown.map(point => point.value));
  const max = Math.max(100, ...shown.map(point => point.value));
  const x = (index: number) => shown.length === 1 ? 300 : 10 + 580 * index / (shown.length - 1);
  const y = (value: number) => 130 - 120 * (value - min) / (max - min);
  const number = (value: number) => value.toLocaleString(localeTag, { maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(localeTag, { dateStyle: 'short' });
  const tickPoints = shown.length > 2 ? [shown[0], shown[Math.floor((shown.length - 1) / 2)], shown[shown.length - 1]] : shown;
  const delta = previous ? Math.round((selected.value - previous.value) * 10) / 10 : undefined;

  return <section className="overflow-hidden rounded-[10px] border border-border bg-card">
    <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
      <h2 className="text-sm font-semibold">{t('evaluation.baselineTrend.title')}</h2>
      <p className="text-xs text-foreground-muted">{t('evaluation.baselineTrend.description')}</p>
      {points.length > 10 && <label className="ml-auto flex items-center gap-2 text-xs text-foreground-muted">
        {t('evaluation.baselineTrend.range')}
        <select className="rounded border border-border bg-card px-2 py-1 text-foreground" value={limit}
          onChange={event => setLimit(Number(event.target.value))}>
          {(points.length > 20 ? [10, 20, 50] : [10, 20]).map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>}
    </header>
    <div className="space-y-3 px-4 py-3">
      <div className="flex gap-2">
        <div className="flex h-36 shrink-0 flex-col justify-between py-1.5 text-right text-[11px] text-foreground-muted" aria-hidden="true">
          {steps.map(step => <span key={step}>{number(max - step * (max - min))}</span>)}
        </div>
        <div className="min-w-0 flex-1 rounded outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary"
          role="group" aria-label={t('evaluation.baselineTrend.title')} aria-keyshortcuts="ArrowLeft ArrowRight Home End" tabIndex={0}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const index = shown.indexOf(selected);
            const targetIndex = event.key === 'Home' ? 0 : event.key === 'End' ? shown.length - 1 :
              Math.max(0, Math.min(shown.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)));
            setSelectedId(shown[targetIndex].experimentId);
          }}>
          <svg viewBox="0 0 600 140" preserveAspectRatio="none" className="h-36 w-full">
            {steps.map(step => <line key={step} x1="10" x2="590" y1={10 + step * 120} y2={10 + step * 120}
              stroke="var(--border)" vectorEffect="non-scaling-stroke" />)}
            {shown.length > 1 && <polyline fill="none" stroke="var(--primary)" strokeWidth="2" vectorEffect="non-scaling-stroke"
              points={shown.map((point, index) => x(index) + ',' + y(point.value)).join(' ')} />}
            {shown.map((point, index) => {
              const active = point.experimentId === selected.experimentId;
              const select = () => setSelectedId(point.experimentId);
              return <circle key={point.experimentId} cx={x(index)} cy={y(point.value)} r={active ? 5.5 : 3.5}
                className="cursor-pointer focus-visible:outline-2 focus-visible:outline-primary" stroke="var(--primary)"
                fill={active || point.isCurrent ? 'var(--primary)' : 'var(--card-bg)'} vectorEffect="non-scaling-stroke"
                role="button" tabIndex={0} aria-pressed={active} aria-label={point.name + ' · ' + number(point.value)}
                onClick={select} onFocus={select} onPointerEnter={select}
                onKeyDown={event => {
                  if (event.key !== ' ' && event.key !== 'Enter') return;
                  event.preventDefault();
                  select();
                }}>
                <title>{point.name} · {number(point.value)}</title>
              </circle>;
            })}
          </svg>
          <div className="flex justify-between px-1 text-[11px] text-foreground-muted" aria-hidden="true">
            {tickPoints.map(point => <span key={point.experimentId}>{date.format(new Date(point.createdAt))}</span>)}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-background-secondary px-3 py-2 text-xs" aria-live="polite">
        <Link href={'/experiments/' + encodeURIComponent(selected.experimentId)} className="font-semibold text-primary hover:underline">
          {selected.name}
        </Link>
        {selected.isCurrent && <span className="text-foreground-muted">{t('evaluation.baselineTrend.current')}</span>}
        <strong className="tabular-nums">{number(selected.value)}</strong>
        {delta !== undefined && <span className="tabular-nums text-foreground-muted">
          {t('evaluation.baselineTrend.change', { value: (delta > 0 ? '+' : '') + number(delta) })}
        </span>}
        <span className="text-foreground-muted">{t('evaluation.baselineTrend.scored', { scored: selected.scoredCases, total: selected.totalCases })}</span>
        {selected.agentName && <span className="text-foreground-muted">
          {selected.agentName}{selected.agentVersion && ' · v' + selected.agentVersion}{selected.model && ' · ' + selected.model}
        </span>}
      </div>
    </div>
  </section>;
}

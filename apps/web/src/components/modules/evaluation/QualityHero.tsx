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

import Link from 'next/link';
import { ArrowDown, ArrowUpRight, Sparkles, Wrench } from 'lucide-react';
import { StatusBadge, type StatusKind } from '@/components/shared/feedback/StatusBadge';
import { useI18n } from '@/i18n/provider';
import type { QualityReport } from '@/lib/api/modules/evaluation/evaluation-insights';
import { formatMetric } from '../../shared/feedback/InsightReadState';

const quality = 'evaluation.qualityInsights.';
const copy = quality + 'hero.';
const tones = { p0: 'text-error', p1: 'text-warning', p2: 'text-foreground-muted' };
const tiers = ['p0', 'p1', 'p2'] as const;
const statusColor = { '达标': 'text-success', '关注': 'text-warning', '异常': 'text-error' };
const statusKind: Record<QualityReport['composite']['status'], StatusKind> = { '达标': 'success', '关注': 'warning', '异常': 'error' };

export function QualityHero({ report, showProblems }: { report: QualityReport; showProblems(): void }) {
  const { t, localeTag } = useI18n();
  const { composite, meta, dimensions, problems, trend, problemCounts } = report;
  const filled = trend.buckets.filter(point => point.n_traces > 0);
  const delta = filled.length >= 2 ? +(filled.at(-1)!.composite - filled[0].composite).toFixed(1) : null;
  const bottleneck = (['process', 'cost'] as const).filter(key => dimensions[key].coverage > 0)
    .sort((a, b) => dimensions[a].score - dimensions[b].score)[0];
  const top = problems.slice(0, 3);
  const format = (value: number | null | undefined) => formatMetric(value ?? null, undefined, localeTag);
  const labels = {
    '达标': t(quality + 'statusMeetsTarget'), '关注': t(quality + 'statusNeedsAttention'), '异常': t(quality + 'statusAbnormal'),
  };

  return <section id="verdict" className="grid min-w-0 scroll-mt-16 gap-5 rounded-xl border border-border bg-card p-4 shadow-sm
    lg:grid-cols-[minmax(12rem,.75fr)_minmax(0,1.2fr)_minmax(0,1.3fr)]">
    <div className="flex min-w-0 flex-col justify-center gap-2">
      <h2 className="text-[11px] font-semibold text-foreground-muted">{t(copy + 'composite')}</h2>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className={'text-[40px] leading-none font-extrabold tracking-tight tabular-nums ' +
          (meta.lowSample ? 'text-foreground-muted' : statusColor[composite.status])}>{format(composite.score)}</span>
        <span className="text-xs font-semibold text-foreground-muted">/100</span>
        {delta !== null && <span title={t(copy + 'trend')} className={'text-xs font-bold tabular-nums ' + (delta < 0 ? 'text-error' : 'text-success')}>
          {delta < 0 ? '▼ ' : '▲ '}{format(Math.abs(delta))}
        </span>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <StatusBadge status={statusKind[composite.status]} label={labels[composite.status]} />
        {composite.capped && <StatusBadge status="error" variant="outline" label={t(copy + 'capped')} />}
      </div>
      <p className={'text-[11px] ' + (meta.lowSample ? 'font-semibold text-warning' : 'text-foreground-muted')}>
        {t(copy + (meta.lowSample ? 'lowSample' : 'deterministic'))}
      </p>
      {meta.truncated && <p className="text-[11px] text-foreground-muted">{t(quality + 'thisReportUsesASubsetOf')}</p>}
      <dl className="flex flex-wrap gap-2">
        {tiers.map(tier => {
          const value = composite[tier];
          return <div key={tier} className="min-w-[52px] space-y-1">
            <div className="flex items-center gap-1 text-[10px] font-semibold">
              <dt className={tones[tier]}>{tier.toUpperCase()}</dt><dd>{value == null ? 'N/A' : format(value)}</dd>
            </div>
            <div aria-hidden className="h-1 overflow-hidden rounded-full bg-background-secondary">
              <span style={{ width: (value ?? 0) + '%' }} className={'block h-full rounded-full bg-current ' + tones[tier]} />
            </div>
          </div>;
        })}
      </dl>
    </div>
    <div className="min-w-0 space-y-2.5">
      <h3 className="flex items-center gap-1.5 text-xs font-bold"><Sparkles size={14} className="text-primary" aria-hidden />{t(copy + 'verdict')}</h3>
      <div className="space-y-1 border-l-2 border-primary pl-3 text-xs leading-5">
        <p className="font-bold">{t(copy + 'status', { status: labels[composite.status] })}</p>
        {composite.capped && <p className="font-semibold text-error">{t(copy + 'capReason')}</p>}
        <p>{bottleneck ? t(copy + 'bottleneck', {
          name: t(quality + bottleneck), score: format(dimensions[bottleneck].score),
        }) : t(copy + 'insufficientCoverage')}</p>
      </div>
      <div className="space-y-1 border-t border-border pt-2 text-xs text-foreground-secondary">
        <p>{t(copy + 'analyzed', { count: meta.n.toLocaleString(localeTag) })}</p>
        <p>{[
          problemCounts.errorEvents !== undefined && t(copy + 'errors', { count: problemCounts.errorEvents.toLocaleString(localeTag) }),
          t(copy + 'clusters', { count: problemCounts.error.toLocaleString(localeTag) }),
          problemCounts.eval > 0 && t(copy + 'evaluationIssues', { count: problemCounts.eval.toLocaleString(localeTag) }),
        ].filter(Boolean).join(' · ')}</p>
      </div>
    </div>
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-bold"><Wrench size={14} className="text-error" aria-hidden />{t(copy + 'fixFirst')}</h3>
        {problemCounts.total > 0 && <button type="button" className="flex items-center gap-0.5 text-xs font-semibold text-primary hover:underline"
          onClick={showProblems}>{t(copy + 'viewAll', { count: problemCounts.total.toLocaleString(localeTag) })}<ArrowDown size={12} aria-hidden /></button>}
      </div>
      {top.length ? <ol className="space-y-1.5">
        {top.map((problem, index) => <li key={problem.key} className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-2">
          <span className={'shrink-0 text-xs font-bold ' + (problem.severity === 'high' ? 'text-error' : problem.severity === 'medium' ? 'text-warning' : 'text-foreground-muted')}>{index + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold" title={problem.desc}>{problem.desc}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-foreground-muted">
              <span className={'rounded px-1 font-semibold ' + (problem.source === '错误' ? 'bg-error-subtle text-error' : 'bg-primary-subtle text-primary')}>
                {t(quality + (problem.source === '错误' ? 'sourceError' : 'sourceEvaluation'))}
              </span>
              <span>{problem.attribution}</span>
              <span>{t(copy + 'frequency', { count: problem.frequency.toLocaleString(localeTag) })}</span>
            </div>
          </div>
          {problem.exampleExecutionId && <Link className="shrink-0 rounded p-1 text-primary hover:bg-primary-subtle"
            href={'/diagnosis?' + new URLSearchParams({ executionId: problem.exampleExecutionId })}
            aria-label={t(copy + 'openDiagnosis', { problem: problem.desc })} prefetch={false}><ArrowUpRight size={14} aria-hidden /></Link>}
        </li>)}
      </ol> : <p className="py-3 text-xs text-foreground-muted">{t(copy + 'noProblems')}</p>}
    </div>
  </section>;
}

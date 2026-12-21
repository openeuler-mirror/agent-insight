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
import { useRouter } from 'next/navigation';
import { ChevronDown, ChevronLeft, ChevronRight, ListChecks, X } from 'lucide-react';
import { useCallback, useState } from 'react';
import { StatusBadge } from '@/components/shared/feedback/StatusBadge';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createEvaluationInsightsApi, type QualityExecution, type TimeRange } from '@/lib/api/modules/evaluation/evaluation-insights';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';

const pageSize = 20;
const api = createEvaluationInsightsApi();
const quality = 'evaluation.qualityInsights.';
const copy = quality + 'executionTable.';
const columns = ['trace', 'agent', 'task', 'score', 'signals', 'status', 'time'] as const;
const palette = {
  success: { background: 'bg-success-subtle', text: 'text-success' },
  warning: { background: 'bg-warning-subtle', text: 'text-warning' },
  error: { background: 'bg-error-subtle', text: 'text-error' },
  pending: { background: 'bg-background-secondary', text: 'text-foreground-muted' },
};
type Signal = keyof typeof palette;

function SignalChip({ signal, name }: { signal: Signal; name: string }) {
  const { t } = useI18n();
  return <span className={'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ' + palette[signal].background + ' ' + palette[signal].text}
    title={name + ' · ' + t(copy + signal)}>
    <span aria-hidden className="size-1.5 rounded-full bg-current" />{name}
  </span>;
}

function executionTime(timestamp: string) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '—';
  const padded = (value: number) => String(value).padStart(2, '0');
  return date.getFullYear() + '/' + padded(date.getMonth() + 1) + '/' + padded(date.getDate()) +
    ' ' + padded(date.getHours()) + ':' + padded(date.getMinutes());
}

function ScoreRow({ execution, agent }: { execution: QualityExecution; agent: string }) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const { id, quality_score: score, timestamp, latency, tool_call_error_count: errors, securityHit } = execution;
  const status = score === null ? 'pending' : score >= 85 ? 'success' : score >= 70 ? 'warning' : 'error';
  const tool = errors === 0 ? 'success' : errors <= 1 ? 'warning' : 'error';
  const cost = latency === null ? 'pending' : latency < 60_000 ? 'success' : latency < 120_000 ? 'warning' : 'error';
  const security = securityHit === undefined ? 'pending' : securityHit ? 'error' : 'success';
  const href = id ? '/diagnosis?' + new URLSearchParams({ executionId: id }) : undefined;
  const cell = 'px-3.5 py-3 align-middle';

  return <tr className={'border-b border-border last:border-b-0 ' + (href ? 'cursor-pointer hover:bg-background-secondary' : '')}
    onClick={href ? event => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest('a')) return;
      router.push(href);
    } : undefined}>
    <td className={cell + ' whitespace-nowrap font-mono text-xs font-semibold'}>
      {href ? <Link href={href} prefetch={false} className="text-primary hover:underline" title={id}
        aria-label={t(copy + 'openDiagnosis', { id })}>{id.slice(0, 14)}</Link> : '—'}
    </td>
    <td className={cell + ' max-w-36 whitespace-normal break-words text-xs font-semibold text-foreground-secondary'}>{agent}</td>
    <td className={cell + ' max-w-[300px] min-w-32 break-words text-xs text-foreground-secondary'}>
      <span className="line-clamp-2" title={execution.query ?? undefined}>{execution.query || '—'}</span>
    </td>
    <td className={cell + ' min-w-24'}>
      <span className={'text-[15px] font-bold tabular-nums ' + palette[status].text}>
        {score === null ? 'N/A' : <>{score.toLocaleString(localeTag)}<span className="text-[10px] text-foreground-muted">/100</span></>}
      </span>
      <span aria-hidden className="mt-1 block h-1.5 overflow-hidden rounded-full bg-background-secondary">
        <span className={'block h-full rounded-full bg-current ' + palette[status].text} style={{ width: (score ?? 0) + '%' }} />
      </span>
    </td>
    <td className={cell}>
      <div className="flex min-w-28 flex-wrap gap-1">
        <SignalChip signal={tool} name={t(copy + 'tool')} />
        <SignalChip signal={cost} name={t(copy + 'cost')} />
        <SignalChip signal={security} name={t(copy + 'security')} />
      </div>
    </td>
    <td className={cell}><StatusBadge status={status} label={t(quality + (status === 'pending' ? 'executionTable.unscored' :
      status === 'success' ? 'statusMeetsTarget' : status === 'warning' ? 'statusNeedsAttention' : 'statusAbnormal'))} /></td>
    <td className={cell + ' whitespace-nowrap font-mono text-[11px] text-foreground-muted'}>
      <time dateTime={timestamp}>{executionTime(timestamp)}</time>
    </td>
  </tr>;
}

export function QualityExecutionTable({
  projectId, agent, skill, from, to, expanded, requested, sampleCount, onToggle, bucketLabel, clearBucket,
}: TimeRange & {
  projectId: string; agent: string; skill: string;
  expanded: boolean; requested: boolean; sampleCount?: number; onToggle(): void;
  bucketLabel?: string; clearBucket(): void;
}) {
  const { t, localeTag } = useI18n();
  const [page, setPage] = useState(1);
  const read = useCallback((signal: AbortSignal) => api.qualityExecutions(projectId, { agent, skill, from, to, page }, signal),
    [projectId, agent, skill, from, to, page]);
  const state = useInsightRead(read, requested, JSON.stringify([projectId, agent, skill, from, to]));
  const result = state?.retained ? undefined : state;
  const data = result?.data;
  const count = state?.data?.total ?? sampleCount;
  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = data?.records.length ? (page - 1) * pageSize + 1 : 0;
  const end = data?.records.length ? start + data.records.length - 1 : 0;
  const format = (value: number) => value.toLocaleString(localeTag);

  return <section id="exec" className="scroll-mt-16 rounded-xl border border-border bg-card shadow-sm">
    <div className="flex flex-wrap items-center gap-2 px-4 py-3">
      <h2 className="min-w-40 flex-1">
        <button type="button" className="flex w-full items-center gap-2 text-left text-sm font-semibold" aria-expanded={expanded}
          aria-controls="quality-execution-content" onClick={onToggle}>
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-success-subtle text-success"><ListChecks size={14} aria-hidden /></span>
          {t(copy + 'title')}
          {count !== undefined && <span className="rounded-md bg-primary-subtle px-1.5 py-0.5 text-[11px] text-primary">
            {t(copy + 'count', { count: format(count) })}
          </span>}
          <span className="ml-auto inline-flex items-center gap-1 text-xs text-primary">
            {t(quality + (expanded ? 'collapse' : 'expand'))}
            <ChevronDown size={12} aria-hidden className={expanded ? 'rotate-180' : undefined} />
          </span>
        </button>
      </h2>
      {bucketLabel && <Button type="button" variant="outline" size="sm" aria-label={t(quality + 'clearTrendBucket')} onClick={clearBucket}>
        {bucketLabel}<X size={13} aria-hidden />
      </Button>}
    </div>
    <div id="quality-execution-content" hidden={!expanded} className="border-t border-border">
      <div className="px-4 py-2 text-xs text-foreground-muted" title={t(quality + 'to', {
        value1: new Date(from).toLocaleString(localeTag), value2: new Date(to).toLocaleString(localeTag),
      })}>{t(copy + 'note')}</div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-border bg-background-secondary"><tr>
            {columns.map(label => <th key={label} scope="col" className="whitespace-nowrap px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-foreground-muted">
              {t(copy + label)}
            </th>)}
          </tr></thead>
          <tbody>
            {data?.records.length ? data.records.map(execution => <ScoreRow key={execution.id} execution={execution} agent={agent} />) :
              <tr><td colSpan={columns.length} className="px-4 py-7 text-center text-xs text-foreground-muted">
                {data ? t(quality + 'noExecutionDetailsForThisTime') :
                  <InsightReadState state={result} loading={t(quality + 'loadingExecutionDetails')} />}
              </td></tr>}
          </tbody>
        </table>
      </div>
      {data && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-foreground-muted">
        <span>{t(copy + 'range', { from: format(start), to: format(end), count: format(total) })}</span>
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="outline" className="size-7" aria-label={t(quality + 'previousPage')}
            disabled={page <= 1} onClick={() => setPage(value => value - 1)}><ChevronLeft size={14} aria-hidden /></Button>
          <span className="px-1.5 font-medium tabular-nums text-foreground-secondary">{format(page)} / {format(totalPages)}</span>
          <Button type="button" size="icon" variant="outline" className="size-7" aria-label={t(quality + 'nextPage')}
            disabled={page >= totalPages} onClick={() => setPage(value => value + 1)}><ChevronRight size={14} aria-hidden /></Button>
        </div>
      </div>}
    </div>
  </section>;
}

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
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import { ExperimentBaselineTrend } from './ExperimentBaselineTrend';
import { createEvaluationClient, type EvaluatorDescriptor, type ExperimentComparisonPair, type ExperimentReport, type ExperimentResult } from '@/lib/api/evaluation';
import { createExperimentManagementApi, type ExperimentCaseRow, type ExperimentManagement } from '@/lib/api/experiment-management';
import { errorMessage } from '@/lib/api/observation';
import { casePageParams, experimentCasePageSizes, type ExperimentCasePage } from '@/lib/experiment-case-page';
import { comparisonScores } from '@/lib/experiment-automatic';
import { AppendCases } from './ExperimentManagement';
import { useEvaluationMutation } from './useEvaluationMutation';

const api = createEvaluationClient();
const management = createExperimentManagementApi();
const box = 'rounded-[10px] border border-border bg-card';
const head: CSSProperties = {
  textAlign: 'left', padding: '8px 12px', fontSize: 11, fontWeight: 600,
  color: 'var(--foreground-muted)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
  position: 'sticky', top: 0, zIndex: 1, background: 'var(--card-bg)',
};
const cell: CSSProperties = {
  padding: '9px 12px', fontSize: 12, color: 'var(--foreground)',
  borderBottom: '1px solid var(--border)', verticalAlign: 'top',
};
const action: CSSProperties = {
  fontSize: 11.5, padding: '3px 10px', borderRadius: 6, lineHeight: 1.5,
  border: '1px solid var(--border)', background: 'var(--card-bg)',
  cursor: 'pointer', textDecoration: 'none', whiteSpace: 'nowrap',
  display: 'inline-flex', alignItems: 'center',
};
const pinned = {
  width: 128, whiteSpace: 'nowrap', position: 'sticky', right: 0,
  background: 'var(--card-bg)', boxShadow: '-6px 0 8px -6px rgba(0,0,0,.18)',
} as const;

function truncate(text: string, max: number) {
  const value = text.replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max) + '…' : value;
}

function average(rows: readonly ExperimentResult[]) {
  const scores = rows.flatMap(row => row.status === 'scored' ? [row.humanScore ?? row.score] : []);
  return scores.length ? scores.reduce((total, score) => total + score, 0) / scores.length : undefined;
}

function scoreText(value: number | undefined, locale: string) {
  return value?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '—';
}

function ComparisonReport({ id, modelA, modelB, pairs, results }: {
  id: string; modelA: string; modelB: string; pairs: readonly ExperimentComparisonPair[]; results: readonly ExperimentResult[];
}) {
  const { t, localeTag } = useI18n();
  const metrics = comparisonScores(pairs, results);
  const i18n = 'evaluation.experimentAutomatic.';
  function comparisonCell(caseId: string | undefined, traceId: string | undefined) {
    return <td style={cell}>
      <p className="mb-1 font-semibold">{scoreText(caseId ? metrics.byCase.get(caseId) : undefined, localeTag)}</p>
      {caseId ? <Link className="text-primary hover:underline" href={`/experiments/${encodeURIComponent(id)}/cases/${encodeURIComponent(caseId)}`}>
        {t('evaluation.experimentAnalytics.details')}</Link> : traceId && <Link className="text-primary hover:underline"
          href={'/trace/' + encodeURIComponent(traceId)}>{t('evaluation.experimentWorkspace.viewTrace')}</Link>}
    </td>;
  }
  return <section className={box + ' overflow-hidden'}>
    <div className="space-y-2 border-b border-border px-4 py-3">
      <h2 className="text-sm font-semibold">{t(i18n + 'comparison')}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {([['modelA', modelA, metrics.scores.a], ['modelB', modelB, metrics.scores.b]] as const).map(([label, model, score]) =>
          <div key={label} className="rounded-md border border-border bg-background-secondary p-3 text-sm">
            <p className="break-all font-medium">{t(i18n + label)} · {model}</p>
            <p className="mt-1 text-foreground-secondary">{t(i18n + 'groupScore')} <strong>{scoreText(score, localeTag)}</strong></p>
          </div>)}
      </div>
      <p className="text-xs text-foreground-muted">{t(i18n + 'pairCounts', {
        paired: metrics.paired, unpaired: metrics.unpaired, incomparable: metrics.incomparable,
      })}</p>
    </div>
    {pairs.length > 0 && <div className="max-h-[32rem] overflow-auto">
      <table className="w-full min-w-96">
        <thead><tr>
          <th scope="col" style={head}>{t('evaluation.experimentAnalytics.input')}</th>
          <th scope="col" style={head}>{t(i18n + 'pairStatus')}</th>
          <th scope="col" style={head}>{t(i18n + 'modelA')}</th>
          <th scope="col" style={head}>{t(i18n + 'modelB')}</th>
        </tr></thead>
        <tbody>{pairs.map(pair => <tr key={pair.id}>
          <td style={{ ...cell, maxWidth: 360, overflowWrap: 'anywhere' }} title={pair.input}>{truncate(pair.input, 120) || '—'}</td>
          <td style={cell}>{t(i18n + pair.status)}{pair.reason && <p className="text-foreground-muted">{t(i18n + 'reason.' + pair.reason)}</p>}</td>
          {comparisonCell(pair.caseA, pair.traceA)}
          {comparisonCell(pair.caseB, pair.traceB)}
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}

function CaseActions({ projectId, experimentId, row, casePage, retryable, onChanged }: {
  projectId: string; experimentId: string; row: ExperimentCaseRow; casePage: string; retryable: boolean; onChanged: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const operation = useEvaluationMutation();
  const active = row.state === 'queued' || row.state === 'running';
  return <>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      <Link href={`/experiments/${encodeURIComponent(experimentId)}/cases/${encodeURIComponent(row.id)}?${casePage}`}
        style={{ ...action, color: 'var(--primary)', borderColor: 'var(--primary)' }}>
        {t('evaluation.experimentAnalytics.details')}
      </Link>
      <button style={{ ...action, color: 'var(--error)' }} disabled={operation.busy} type="button" onClick={() => {
        if (window.confirm(t('evaluation.experimentManagement.removeThisCaseFromTheExperiment'))) {
          void operation.run('delete-case', async signal => {
            const deleted = await management.deleteCase(projectId, experimentId, row.id, signal);
            if (signal.aborted) return;
            if (deleted.experimentDeleted) router.replace('/experiments');
            else onChanged();
          });
        }
      }}>{t(active ? 'evaluation.experimentList.stopAndDelete' : 'common.delete')}</button>
      {retryable && !active && <button style={action} disabled={operation.busy} type="button" onClick={() =>
        void operation.run('retry-case', async (signal, key) => {
          await management.retryCase(projectId, experimentId, row.id, key, signal);
          if (!signal.aborted) onChanged();
        })}>{t('evaluation.experimentAnalytics.retry')}</button>}
    </div>
    {operation.error && <p role="alert" className="mt-1 break-words text-xs text-error">{operation.error}</p>}
  </>;
}

export function ExperimentReportAnalytics({ projectId, report, revision, onChanged, initialCasePage }: {
  projectId: string; report: ExperimentReport; revision: number; onChanged: () => void;
  initialCasePage?: ExperimentCasePage;
}) {
  const { t, localeTag } = useI18n();
  const { experiment, job, results } = report;
  const [descriptors, setDescriptors] = useState<EvaluatorDescriptor[]>([]);
  const [data, setData] = useState<ExperimentManagement>();
  const [error, setError] = useState('');
  const [append, setAppend] = useState(false);
  const [cursors, setCursors] = useState<string[]>(initialCasePage?.cursors ?? []);
  const [limit, setLimit] = useState(initialCasePage?.limit ?? 20);
  const [focus, setFocus] = useState(initialCasePage?.focus);
  const focusRow = useRef<HTMLTableRowElement>(null);
  const watch = useEvaluationMutation();
  const cursor = cursors.at(-1);
  const casePage = casePageParams({ limit, cursors });

  useEffect(() => {
    if (focus && data) focusRow.current?.scrollIntoView({ block: 'center' });
  }, [focus, data]);

  useEffect(() => {
    const request = new AbortController();
    api.listEvaluators(projectId, request.signal).then(({ items }) => {
      if (!request.signal.aborted) setDescriptors(items);
    }).catch(() => {});
    return () => request.abort();
  }, [projectId]);

  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const next = await management.listCases(projectId, experiment.id, { cursor, limit }, request.signal);
        if (request.signal.aborted) return;
        setError('');
        if (cursor && !next.cases.length) {
          setData(undefined);
          setFocus(undefined);
          setCursors(previous => previous.slice(0, -1));
          return;
        }
        setData(next);
        if (next.cases.some(row => row.retry?.state === 'queued' || row.retry?.state === 'running')) {
          timer = setTimeout(() => void read(), 1000);
        }
      } catch (failure) {
        if (!request.signal.aborted) setError(errorMessage(failure));
      }
    }
    void read();
    return () => { request.abort(); clearTimeout(timer); };
  }, [projectId, experiment.id, cursor, limit, revision, job?.completedCases, job?.state]);

  useEffect(() => {
    if (!data?.watchMode || job?.state === 'queued' || job?.state === 'running') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') onChanged();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [data?.watchMode, job?.state, onChanged]);

  if (experiment.plan.mode === 'benchmark') return null;
  const expected = experiment.plan.evaluators;
  const total = job?.totalCases ?? (experiment.plan.mode === 'score_only' ? experiment.plan.evidence.length : undefined);
  const published = (job?.state ?? experiment.state) === 'completed';
  const isTrajectory = (row: ExperimentResult) => descriptors.find(item =>
    item.key === row.evaluator.key && item.version === row.evaluator.version)?.required.includes('trajectory') ?? false;
  const cases = data?.cases ?? [];
  const comparison = experiment.plan.mode === 'score_only' ? experiment.plan.comparison : undefined;
  const pairs = experiment.plan.mode === 'score_only' ? experiment.plan.comparisonPairs ?? [] : [];
  function show(next: string[]) { setData(undefined); setError(''); setFocus(undefined); setCursors(next); }
  const breakdown = expected.map(evaluator => {
    const rows = results.filter(row => row.evaluator.key === evaluator.key && row.evaluator.version === evaluator.version);
    return { evaluator, scored: rows.filter(row => row.status === 'scored').length, failed: rows.filter(row => row.status === 'unscored').length,
      adjusted: rows.filter(row => row.humanScore != null).length, score: published ? average(rows) : undefined };
  });

  return <div className="space-y-3.5">
    {data?.watchMode && <section className="flex flex-wrap items-center gap-3 rounded-[10px] border px-4 py-3 text-xs"
      style={{ background: 'var(--tag-green-bg)', borderColor: 'var(--tag-green-fg)' }}>
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: 'var(--tag-green-fg)' }} />
      <strong style={{ color: 'var(--tag-green-fg)' }}>{t('evaluation.experimentParity.watching')}</strong>
      <p className="text-foreground-secondary">{t('evaluation.experimentParity.watchMessage')}</p>
      <Button type="button" size="sm" variant="outline" className="ml-auto" disabled={watch.busy}
        onClick={() => void watch.run('stop-watch', async signal => {
          await management.stopWatch(projectId, experiment.id, signal);
          if (!signal.aborted) { setData(previous => previous && ({ ...previous, watchMode: false })); onChanged(); }
        })}>{t('evaluation.experimentManagement.stopAutomaticTracking')}</Button>
      {watch.error && <p role="alert" className="w-full break-words text-error">{watch.error}</p>}
    </section>}
    {comparison && <ComparisonReport id={experiment.id} modelA={comparison.modelA} modelB={comparison.modelB}
      pairs={pairs} results={published ? results : []} />}
    <section className={`${box} px-5 py-[18px]`}>
      <h2 className="mb-2 text-xs font-semibold text-foreground-secondary">{t('evaluation.experimentAnalytics.overall', { total: total ?? '—' })}</h2>
      <p className="flex flex-wrap items-baseline gap-2.5"><strong className="text-[34px] leading-none text-primary">
        {scoreText(published ? average(results) : undefined, localeTag)}</strong>
        <span className="text-[11px] text-foreground-muted">{t('evaluation.experimentAnalytics.averageNote')}</span>
      </p>
    </section>
    {breakdown.length > 0 && <section className={box}>
      <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold">{t('evaluation.experimentAnalytics.breakdown')}</h2>
      <div className="space-y-3 px-4 py-3">
        {breakdown.map(({ evaluator, scored, failed, adjusted, score }) => <div key={evaluator.key + '@' + evaluator.version}
          className="grid items-center gap-2.5 sm:grid-cols-[minmax(7rem,15rem)_1fr_auto]">
          <Link className="min-w-0 break-words text-xs font-semibold hover:text-primary" href={'/metrics/evaluators/' +
            encodeURIComponent(evaluator.key) + '?' + new URLSearchParams({ version: evaluator.version })}>{evaluator.key} · {evaluator.version}</Link>
          <div className="flex items-center gap-2.5">
            <div className="h-2 grow overflow-hidden rounded bg-background-secondary" aria-hidden>
              <div className="h-full rounded bg-primary" style={{ width: `${Math.min(100, Math.max(0, score ?? 0))}%` }} />
            </div>
            <span className="min-w-10 text-right text-sm font-bold text-primary">{scoreText(score, localeTag)}</span>
          </div>
          <div className="text-right text-[11px] text-foreground-muted">
            <p>{t('evaluation.experimentAnalytics.scored', { scored, total: total ?? '—' })}</p>
            {failed > 0 && <p className="text-error">{t('evaluation.experimentAnalytics.failed', { count: failed })}</p>}
            {adjusted > 0 && <p className="text-warning">{t('evaluation.experimentAnalytics.adjusted', { count: adjusted })}</p>}
          </div>
        </div>)}
      </div>
    </section>}
    {!!report.baselineTrend?.length && <ExperimentBaselineTrend key={experiment.id} points={report.baselineTrend} />}
    <section className={`${box} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold">{t('evaluation.experimentAnalytics.caseDetails')}</h2>
        {experiment.plan.mode === 'score_only' && !comparison && <button type="button" aria-expanded={append}
          style={{ ...action, color: 'var(--primary)', borderColor: 'var(--primary)', fontWeight: 600 }}
          onClick={() => setAppend(value => !value)}>+ {t('evaluation.experimentManagement.addTraceCases')}</button>}
      </div>
      {append && <div className="p-4"><AppendCases projectId={projectId} experiment={experiment} onChanged={onChanged} /></div>}
      {error && <p role="alert" className="break-words p-4 text-xs text-error">{error}</p>}
      {!data && !error && <p role="status" className="p-4 text-xs text-foreground-muted">{t('evaluation.experimentManagement.loadingCase')}</p>}
      {data && !cases.length && <p className="p-4 text-xs text-foreground-muted">{t('evaluation.experimentWorkspace.noScoresYet')}</p>}
      {data && focus && !cases.some(row => row.id === focus) &&
        <p role="status" className="px-4 py-2 text-xs text-foreground-muted">{t('evaluation.experimentParity.focusUnavailable')}</p>}
      {cases.length > 0 && <div className="overflow-x-auto">
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1100 }}>
          <thead><tr>
            {['input', 'expected', 'progress', 'output', 'overallScore', 'resultScore', 'trajectoryScore', 'actions'].map((key, index) =>
              <th scope="col" key={key} style={index === 7 ? { ...head, ...pinned, zIndex: 2, textAlign: 'center' }
                : index >= 4 ? { ...head, width: 72 } : head}>{t('evaluation.experimentAnalytics.' + key)}</th>)}
          </tr></thead>
          <tbody>{cases.map(row => {
            const caseResults = data?.results.filter(item => item.caseId === row.id) ?? [];
            const highlighted = row.id === focus;
            return <tr key={row.id} ref={highlighted ? focusRow : undefined} style={{
              scrollMarginBlock: 80, background: highlighted ? 'var(--background-secondary)' : undefined,
            }}>
              <td style={{ ...cell, maxWidth: 280 }} title={row.input}>
                {comparison && row.comparisonSide && <span className="mr-1.5 font-semibold text-primary">
                  {t(row.comparisonSide === 'a' ? 'evaluation.experimentAutomatic.modelA' : 'evaluation.experimentAutomatic.modelB')}
                </span>}
                {truncate(row.input || row.id, 80)}
              </td>
              <td style={{ ...cell, maxWidth: 220 }} title={row.expectedOutput}>{row.expectedOutput
                ? truncate(row.expectedOutput, 60) : <span className="text-[11px] text-foreground-muted">{t('evaluation.experimentParity.referenceMissing')}</span>}</td>
              <td style={{ ...cell, maxWidth: 240 }}>{t('evaluation.experimentWorkspace.' + (row.state === 'cancelled' ? 'canceled' : row.retry?.state ?? row.state))}</td>
              <td style={{ ...cell, maxWidth: 280, color: 'var(--foreground-secondary)' }} title={row.actualOutput}>
                {row.actualOutput ? truncate(row.actualOutput, 80) : row.traceId
                  ? <Link className="text-primary hover:underline" href={'/trace/' + encodeURIComponent(row.traceId)}>{t('evaluation.experimentWorkspace.viewTrace')}</Link> : '—'}
              </td>
              <td style={{ ...cell, fontWeight: 700 }}>{scoreText(average(caseResults), localeTag)}</td>
              <td style={cell}>{scoreText(average(caseResults.filter(item => !isTrajectory(item))), localeTag)}</td>
              <td style={cell}>{scoreText(average(caseResults.filter(isTrajectory)), localeTag)}</td>
              <td style={{ ...cell, ...pinned }}>
                <CaseActions projectId={projectId} experimentId={experiment.id} row={row} casePage={casePage.toString()}
                  retryable={row.state === 'failed' || caseResults.some(item => item.status === 'unscored')} onChanged={onChanged} />
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {data && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-2 text-xs text-foreground-muted">
        <label className="inline-flex items-center gap-1.5">{t('evaluation.experimentList.pageSize')}
          <select className="rounded border border-border bg-card px-2 py-1" value={limit} onChange={event => { setLimit(Number(event.target.value)); show([]); }}>
            {experimentCasePageSizes.map(size => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <Button size="sm" variant="outline" type="button" disabled={!cursor}
          onClick={() => show(cursors.slice(0, -1))}>{t('evaluation.benchmarkResultView.previousPage')}</Button>
        <span>{cursors.length + 1}{total !== undefined ? ' / ' + Math.max(1, Math.ceil(total / limit)) : ''}</span>
        <Button size="sm" variant="outline" type="button" disabled={!data.nextCursor} onClick={() => {
          if (data.nextCursor) show([...cursors, data.nextCursor]);
        }}>{t('evaluation.benchmarkResultView.nextPage')}</Button>
      </div>}
    </section>
  </div>;
}

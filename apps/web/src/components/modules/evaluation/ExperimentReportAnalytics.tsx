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
import { Check, ChevronRight, Circle, CircleAlert, LoaderCircle, Minus, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/shared/ui/button';
import { evaluatorLabels } from './EvaluatorCatalog';
import { WorkbenchExperimentProgress } from '@/components/modules/evaluation/WorkbenchExperimentProgress';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type EvaluatorDescriptor, type ExperimentComparisonPair, type ExperimentReport, type ExperimentResult } from '@/lib/api/modules/evaluation/evaluation';
import { createExperimentManagementApi, type ExperimentCaseRow, type ExperimentManagement } from '@/lib/api/modules/evaluation/experiment-management';
import { isNativeWorkbenchExperiment, type WorkbenchExperiment } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { casePageParams, type ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';
import { comparisonPairVerdict, comparisonScores, skillComparisonScores } from '@/lib/modules/evaluation/experiment-automatic';
import { averageExperimentScore as average, effectiveExperimentScore, experimentScoreValues, isTrajectoryExperimentScore } from '@/lib/modules/evaluation/experiment-score';
import { canAppendExperimentCases } from '@/lib/modules/evaluation/experiment-append-cases';
import { AddExperimentCasesDialog } from './AddExperimentCasesDialog';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useEvaluationMutation } from './useEvaluationMutation';
import { OrdinaryCaseProgress } from './OrdinaryCaseProgress';
import { ExecutionFailureNotice } from './ExperimentCaseDetail';
import { caseExecutionFailure } from '@/lib/modules/evaluation/experiment-case-progress';
import { action, box, CaseDetailsLink, cell, ExperimentOverallScore, ExperimentReportPagination, head, pinned, replaceCasePageUrl, scoreText, truncate } from './ExperimentReportPresentation';

const api = createEvaluationClient();
const management = createExperimentManagementApi();
const comparableRateThreshold = 0.7;
type ComparisonContext = {
  projectId: string;
  id: string;
  casePage: string;
  descriptors: readonly EvaluatorDescriptor[];
  published: boolean;
  onOpenCase?: (caseId: string) => void;
};

function ComparisonDrawerSide({ projectId, id, casePage, descriptors, published, onOpenCase, side, model, caseId, traceId }: ComparisonContext & {
  side: 'a' | 'b'; model: string; caseId?: string; traceId?: string;
}) {
  const { t, localeTag } = useI18n();
  const read = useCallback(async (signal: AbortSignal) => {
    const data = await management.listCases(projectId, id, { caseId, limit: 1 }, signal);
    return { row: data.cases.find(item => item.id === caseId), results: published ? data.results.filter(item => item.caseId === caseId) : [] };
  }, [projectId, id, caseId, published]);
  const state = useInsightRead(read, Boolean(caseId));
  const row = state?.data?.row;
  const results = state?.data?.results ?? [];
  const categoryRows = (trajectory: boolean) => results.filter(result => isTrajectoryExperimentScore(result, descriptors) === trajectory);
  const scores = [
    { key: 'overall', label: t('evaluation.experimentAnalytics.overallScore'), value: average(results) },
    { key: 'result', label: t('evaluation.customEvaluatorWorkspace.resultEvaluation'), value: average(categoryRows(false)) },
    { key: 'trajectory', label: t('evaluation.customEvaluatorWorkspace.trajectoryEvaluation'), value: average(categoryRows(true)) },
  ];
  return <section data-comparison-drawer-side={side} className="min-w-0 space-y-4 p-4">
    <header className="flex flex-wrap items-center gap-2 text-xs">
      <h3 className={'rounded px-2 py-1 font-semibold ' + (side === 'a' ? 'bg-group-a-subtle text-group-a' : 'bg-group-b-subtle text-group-b')}>
        {t(side === 'a' ? 'evaluation.experimentAutomatic.modelA' : 'evaluation.experimentAutomatic.modelB')}
      </h3>
      <span className="min-w-0 break-all text-foreground-secondary">{model}</span>
    </header>
    {caseId ? <InsightReadState state={state} loading={t('evaluation.experimentCaseDetail.loadingCase')} /> :
      <p className="text-xs text-foreground-muted">{t(traceId ? 'evaluation.experimentAutomatic.pairTraceWithoutCase' : 'evaluation.experimentAutomatic.pairMissingTrace')}</p>}
    {state?.data && !row && <p className="text-xs text-foreground-muted">{t('evaluation.experimentAutomatic.pairCaseUnavailable')}</p>}
    {row && <>
      <div>
        <h4 className="mb-1 text-xs font-semibold text-foreground-muted">{t('evaluation.experimentAnalytics.output')}</h4>
        <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background-secondary p-3 text-sm">
          {row.actualOutput || t('evaluation.experimentAutomatic.pairOutputMissing')}
        </p>
      </div>
      <dl className="divide-y divide-border rounded-md border border-border px-3 text-xs">
        {scores.map(score => <div key={score.key} className="flex items-center justify-between gap-2 py-2">
          <dt className="text-foreground-secondary">{score.label}</dt>
          <dd data-comparison-score={score.key} className="font-mono font-semibold tabular-nums">{scoreText(score.value, localeTag)}</dd>
        </div>)}
      </dl>
    </>}
    <div className="flex flex-wrap gap-3 text-xs">
      {caseId && row && <CaseDetailsLink id={id} caseId={caseId} casePage={casePage} onOpenCase={onOpenCase} className="text-primary hover:underline" />}
      {traceId && <Link href={'/trace/' + encodeURIComponent(traceId)} className="text-primary hover:underline">
        {t('evaluation.experimentWorkspace.viewTrace')}
      </Link>}
    </div>
  </section>;
}

function ComparisonDrawer({ pair, modelA, modelB, onClose, onOpenCase, ...context }: ComparisonContext & {
  pair: ExperimentComparisonPair; modelA: string; modelB: string; onClose: () => void;
}) {
  const { t } = useI18n();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  function dismiss() {
    dialog.current?.close();
    onClose();
  }
  const openCase = onOpenCase && ((caseId: string) => { dismiss(); onOpenCase(caseId); });
  return <dialog ref={dialog} data-comparison-drawer="" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}
    className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(960px,100vw)] max-w-none overflow-y-auto overscroll-contain border-l border-border bg-background p-0 text-foreground shadow-xl backdrop:bg-foreground/25">
    <header className="sticky top-0 z-10 space-y-2 border-b border-border bg-background px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={title} className="font-semibold">{t('evaluation.experimentAutomatic.pairDetail')}</h2>
          <p className="text-xs text-foreground-muted">{t('evaluation.experimentAutomatic.' + pair.status)}
            {pair.reason && ' · ' + t('evaluation.experimentAutomatic.reason.' + pair.reason)}</p>
        </div>
        <Button type="button" variant="ghost" size="icon" className="shrink-0" onClick={dismiss}>
          <X size={16} aria-hidden /><span className="sr-only">{t('common.close')}</span>
        </Button>
      </div>
      <p className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-sm">{pair.input}</p>
    </header>
    <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
      <ComparisonDrawerSide {...context} onOpenCase={openCase} side="a" model={modelA} caseId={pair.caseA} traceId={pair.traceA} />
      <ComparisonDrawerSide {...context} onOpenCase={openCase} side="b" model={modelB} caseId={pair.caseB} traceId={pair.traceB} />
    </div>
  </dialog>;
}

function ComparisonReport({ modelA, modelB, pairs, results, ...context }: ComparisonContext & {
  modelA: string; modelB: string; pairs: readonly ExperimentComparisonPair[]; results: readonly ExperimentResult[];
}) {
  const { t, localeTag } = useI18n();
  const [drawerPair, setDrawerPair] = useState<ExperimentComparisonPair>();
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<'all' | 'a' | 'b' | 'tie'>('all');
  const metrics = comparisonScores(pairs, results);
  const i18n = 'evaluation.experimentAutomatic.';
  const pageSize = 8;
  const comparable = pairs.filter(pair => pair.status === 'paired');
  const verdictOf = (pair: ExperimentComparisonPair) => comparisonPairVerdict(
    pair.caseA ? metrics.byCase.get(pair.caseA) : undefined, pair.caseB ? metrics.byCase.get(pair.caseB) : undefined);
  const filtered = filter === 'all' ? comparable : comparable.filter(pair => verdictOf(pair) === filter);
  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, lastPage);
  const a = metrics.scores.a;
  const b = metrics.scores.b;
  const comparableRate = pairs.length ? metrics.paired / pairs.length : 0;
  const lowCoverage = pairs.length > 0 && comparableRate < comparableRateThreshold;
  const conclusion = lowCoverage ? t(i18n + 'lowComparableRate', {
    rate: comparableRate.toLocaleString(localeTag, { style: 'percent', maximumFractionDigits: 0 }),
  }) : a === undefined || b === undefined ? t(i18n + 'awaitingConclusion') : a === b
    ? t(i18n + 'tiedConclusion', { score: scoreText(a, localeTag) })
    : t(i18n + 'leadingConclusion', { group: a > b ? 'A' : 'B', difference: scoreText(Math.abs(a - b), localeTag),
      higher: scoreText(Math.max(a, b), localeTag), lower: scoreText(Math.min(a, b), localeTag) });
  const sides = [
    { key: 'a', label: 'modelA', model: modelA, score: a, ids: new Set(comparable.map(pair => pair.caseA)) },
    { key: 'b', label: 'modelB', model: modelB, score: b, ids: new Set(comparable.map(pair => pair.caseB)) },
  ];
  const groups = sides.map(side => {
    const rows = results.filter(result => side.ids.has(result.caseId));
    return { ...side, rows, completed: new Set(rows.map(row => row.caseId)).size };
  });
  const evaluators = [...new Map(results.map(({ evaluator }) => [evaluator.key + '@' + evaluator.version, evaluator])).entries()];
  const unavailable = pairs.filter(pair => pair.status !== 'paired');
  const scoreColumns = ['overallScore', 'resultScore', 'trajectoryScore'] as const;
  function comparisonCell(caseId: string | undefined, traceId: string | undefined) {
    const rows = caseId ? results.filter(result => result.caseId === caseId) : [];
    const trajectory = (row: ExperimentResult) => isTrajectoryExperimentScore(row, context.descriptors);
    return <>
      <td style={cell}>
        <p className="mb-1 font-semibold">{scoreText(caseId ? metrics.byCase.get(caseId) : undefined, localeTag)}</p>
        {caseId ? <CaseDetailsLink id={context.id} caseId={caseId} casePage={context.casePage} onOpenCase={context.onOpenCase}
          className="text-primary hover:underline" /> : traceId && <Link className="text-primary hover:underline"
            href={'/trace/' + encodeURIComponent(traceId)}>{t('evaluation.experimentWorkspace.viewTrace')}</Link>}
      </td>
      <td style={cell}>{scoreText(average(rows.filter(row => !trajectory(row))), localeTag)}</td>
      <td style={cell}>{scoreText(average(rows.filter(trajectory)), localeTag)}</td>
    </>;
  }
  return <div className="space-y-3">
    <div className={'flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-4 py-3 text-sm ' +
      (lowCoverage ? 'border-warning-border bg-warning-subtle text-warning' : 'border-primary-border bg-primary-subtle text-primary')}>
      <strong>{conclusion}</strong>
      <span className="text-xs text-foreground-muted">{t(i18n + 'comparablePairs', { paired: metrics.paired, total: pairs.length })}</span>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">{groups.map(group => <section key={group.key} className={box + ' p-4'}>
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <h2 className={'rounded-md px-2 py-0.5 font-semibold ' + (group.key === 'a' ? 'bg-group-a-subtle text-group-a' : 'bg-group-b-subtle text-group-b')}>
          {t(i18n + group.label)}
        </h2>
        <span className="min-w-0 wrap-anywhere text-foreground-muted">{group.model}</span>
        <span className="ml-auto text-foreground-muted">{group.completed} / {metrics.paired}</span>
      </header>
      <p className="mt-2 flex justify-between border-t border-border pt-2 text-xs text-foreground-secondary">
        {t('evaluation.experimentList.overallScore')} <strong>{scoreText(group.score, localeTag)}</strong>
      </p>
    </section>)}</div>
    {evaluators.length > 0 && <section className={box + ' space-y-2 p-4'}>
      <h2 className="text-xs font-semibold">{t(i18n + 'evaluatorBreakdown')}</h2>
      {evaluators.map(([key, evaluator]) => <div key={key} className="grid items-center gap-2 text-xs sm:grid-cols-[minmax(8rem,1fr)_2fr_2fr]">
        <p className="truncate" title={evaluator.key}>{evaluator.key}</p>
        {groups.map(group => {
          const matching = group.rows.filter(row => row.evaluator.key === evaluator.key && row.evaluator.version === evaluator.version);
          const score = average(matching);
          return <div key={group.key} className="flex items-center gap-2" aria-label={t(i18n + group.label)}>
            <div className="h-3.5 flex-1 rounded bg-background-secondary" aria-hidden="true">
              <div className={'h-full rounded ' + (group.key === 'a' ? 'bg-group-a' : 'bg-group-b')}
                style={{ width: `${Math.max(0, Math.min(100, score ?? 0))}%` }} />
            </div>
            <span className="font-mono">{scoreText(score, localeTag)}</span>
            <span className="text-foreground-muted">{matching.filter(row => row.status === 'scored').length} / {metrics.paired}</span>
          </div>;
        })}
      </div>)}
    </section>}
    <section className={box + ' overflow-hidden'}>
    <h2 className="border-b border-border px-4 py-2.5 text-xs font-semibold">{t(i18n + 'pairingDetails')}</h2>
    <div className="flex flex-wrap gap-2 px-4 py-2.5">
      {(['all', 'a', 'b', 'tie'] as const).map(value => <button key={value} type="button" className="ai-filter-chip"
        data-active={filter === value || undefined} aria-pressed={filter === value} onClick={() => { setFilter(value); setPage(1); }}>
        {t(value === 'all' ? 'common.all' : i18n + 'verdict.' + value)}{' '}
        <span className="ai-filter-chip__count">{value === 'all' ? comparable.length : comparable.filter(pair => verdictOf(pair) === value).length}</span>
      </button>)}
    </div>
    {filtered.length > 0 ? <div className="overflow-auto">
      <table className="w-full min-w-[850px]">
        <thead><tr>
          <th scope="col" rowSpan={2} style={head}>{t('evaluation.experimentAnalytics.input')}</th>
          <th scope="colgroup" colSpan={3} style={{ ...head, color: 'var(--group-a)' }}>{t(i18n + 'modelA')}</th>
          <th scope="colgroup" colSpan={3} style={{ ...head, color: 'var(--group-b)' }}>{t(i18n + 'modelB')}</th>
          <th scope="col" rowSpan={2} style={head}>{t(i18n + 'pairVerdict')}</th>
          <th scope="col" rowSpan={2} style={head}>{t('tracePage.columnActions')}</th>
        </tr><tr>
          {groups.flatMap(group => scoreColumns.map(key => <th key={group.key + key} scope="col" style={head}>
            {t('evaluation.experimentAnalytics.' + key)}
          </th>))}
        </tr></thead>
        <tbody>{filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(pair => <tr key={pair.id} data-comparison-pair-row="" className="cursor-pointer hover:bg-background-secondary"
          onClick={event => {
            if (event.target instanceof Element && !event.target.closest('a, button')) {
              event.currentTarget.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.focus({ preventScroll: true });
              setDrawerPair(pair);
            }
          }}>
          <td style={{ ...cell, maxWidth: 360, overflowWrap: 'anywhere' }} title={pair.input}>{truncate(pair.input, 120) || '—'}</td>
          {comparisonCell(pair.caseA, pair.traceA)}
          {comparisonCell(pair.caseB, pair.traceB)}
          <td style={cell}>{t(i18n + 'verdict.' + verdictOf(pair))}</td>
          <td style={cell}><Button type="button" variant="outline" size="sm" aria-haspopup="dialog" onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            setDrawerPair(pair);
          }}>
            {t(i18n + 'pairDetail')}
          </Button></td>
        </tr>)}</tbody>
      </table>
    </div> : <p className="px-4 pb-4 text-xs text-foreground-muted">{t(i18n + 'noComparableMatches')}</p>}
    {lastPage > 1 && <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-2 text-xs">
      <Button type="button" size="sm" variant="outline" className="border-border" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>
        {t('evaluation.benchmarkResultView.previousPage')}
      </Button>
      <span>{currentPage} / {lastPage}</span>
      <Button type="button" size="sm" variant="outline" className="border-border" disabled={currentPage >= lastPage} onClick={() => setPage(currentPage + 1)}>
        {t('evaluation.benchmarkResultView.nextPage')}
      </Button>
    </div>}
    </section>
    {unavailable.length > 0 && <section className={box + ' p-4 text-xs'}>
      <h2 className="mb-2 font-semibold text-foreground-muted">{t(i18n + 'unavailablePairs', { count: unavailable.length })}</h2>
      <ul className="space-y-1">{unavailable.slice(0, 10).map(pair => <li key={pair.id} className="wrap-anywhere">
        <button type="button" className="text-left hover:underline" onClick={() => setDrawerPair(pair)}>{truncate(pair.input, 40)}</button>{' '}
        <span className="text-foreground-muted">{t(i18n + pair.status)}{pair.reason && ` · ${t(i18n + 'reason.' + pair.reason)}`}</span>
      </li>)}</ul>
    </section>}
    {drawerPair && <ComparisonDrawer {...context} pair={drawerPair} modelA={modelA} modelB={modelB} onClose={() => setDrawerPair(undefined)} />}
  </div>;
}

function CaseActions({ projectId, experimentId, row, casePage, retryable, onChanged, onOpenCase }: {
  projectId: string; experimentId: string; row: ExperimentCaseRow; casePage: string; retryable: boolean; onChanged: () => void;
  onOpenCase?: (caseId: string) => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const operation = useEvaluationMutation();
  const [retrying, setRetrying] = useState(false);
  const active = row.state === 'queued' || row.state === 'running';
  const retryPending = retrying || row.retry?.state === 'queued' || row.retry?.state === 'running';
  const nativeWorkbench = isNativeWorkbenchExperiment(experimentId);
  return <>
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      <CaseDetailsLink id={experimentId} caseId={row.id} casePage={casePage} onOpenCase={onOpenCase}
        style={{ ...action, color: 'var(--primary)', borderColor: 'var(--primary)' }} />
      {!nativeWorkbench && <button style={{ ...action, color: 'var(--error)' }} disabled={operation.busy} type="button" onClick={() => {
        if (window.confirm(t('evaluation.experimentManagement.removeThisCaseFromTheExperiment'))) {
          void operation.run('delete-case', async signal => {
            const deleted = await management.deleteCase(projectId, experimentId, row.id, signal);
            if (signal.aborted) return;
            if (deleted.experimentDeleted) router.replace('/experiments');
            else onChanged();
          });
        }
      }}>{t(active ? 'evaluation.experimentList.stopAndDelete' : 'common.delete')}</button>}
      {(retryPending || retryable && !active) && <button style={action} disabled={operation.busy || retryPending} type="button" onClick={() => {
        setRetrying(true);
        void operation.run('retry-case', async (signal, key) => {
          await management.retryCase(projectId, experimentId, row.id, key, signal);
          if (!signal.aborted) onChanged();
        }).finally(() => setRetrying(false));
      }}>{t(retryPending ? 'evaluation.experimentAnalytics.retrying' : 'evaluation.experimentAnalytics.retry')}</button>}
    </div>
    {operation.error && <p role="alert" className="mt-1 break-words text-xs text-error">{operation.error}</p>}
  </>;
}

function WorkbenchTraceLinks({ row, results }: { row: ExperimentCaseRow; results: readonly ExperimentResult[] }) {
  const { t } = useI18n();
  const labels = evaluatorLabels(t);
  const execution = row.traceId && '/trace/' + encodeURIComponent(row.traceId) +
    (row.executionSpanId ? '?' + new URLSearchParams({ spanId: row.executionSpanId }) : '');
  return <div className="mt-1 flex flex-col items-start gap-1 break-words text-xs">
    {execution ? <Link href={execution} prefetch={false} className="text-primary hover:underline">
      {t('evaluation.experimentWorkspace.viewExecutionTrace')}
    </Link> : row.progress?.traceLinkPending ? <span>{t('evaluation.experimentWorkspace.traceLinkPending')}</span>
      : row.actualOutput && row.progress?.phase === 'result' && <span>{t('evaluation.experimentWorkspace.traceLinkMissing')}</span>}
    {results.map(result => {
      const id = result.evaluationTraceId;
      if (!id || !/^[a-f0-9]{32}$/.test(id)) return null;
      const name = labels[result.evaluator.key]?.name ??
        (typeof result.evidence?.evaluatorName === 'string' ? result.evidence.evaluatorName : result.evaluator.key);
      return <Link key={result.evaluator.key + '@' + result.evaluator.version} href={'/trace/' + id} prefetch={false}
        className="max-w-full text-primary hover:underline" title={name}>
        {t('evaluation.experimentCaseDetail.viewEvaluationTrace')}{results.length > 1 && ' · ' + name}
      </Link>;
    })}
  </div>;
}

function WorkbenchCaseProgress({ row, results, evaluatorCount, agentRuns, groupLabel }: {
  row: ExperimentCaseRow; results: readonly ExperimentResult[]; evaluatorCount: number; agentRuns: boolean; groupLabel?: string;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const retrying = row.retry?.state === 'queued' || row.retry?.state === 'running';
  const state = retrying ? row.retry?.state ?? row.state : row.state;
  const active = state === 'queued' || state === 'running';
  const failure = row.retry?.error;
  const scored = experimentScoreValues(results).length;
  const Icon = state === 'completed' ? Check : state === 'failed' ? CircleAlert : state === 'running' ? LoaderCircle : state === 'cancelled' ? Minus : Circle;
  const status = t('evaluation.experimentWorkspace.' + (state === 'cancelled' ? 'canceled' : state));
  const input = truncate(row.input || row.id, 80);
  const task = groupLabel ? groupLabel + ' · ' + input : input;

  return <>
    <button type="button" aria-haspopup="dialog" aria-label={t('evaluation.harborReport.openProgress', { task })}
      className={'inline-flex items-center gap-2 rounded-md text-left' + (state === 'failed' ? ' text-error' : '')}
      onClick={() => dialog.current?.showModal()}>
      <Icon aria-hidden className={'size-4 shrink-0' + (state === 'running' ? ' motion-safe:animate-spin' : '')} />
      {status}<ChevronRight aria-hidden className="size-3" />
    </button>
    <dialog ref={dialog} aria-labelledby={titleId}
      className="m-auto max-h-[85vh] w-[calc(100%-2rem)] max-w-[512px] overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/45">
      <header className="mb-3 flex items-center justify-between gap-2">
        <h3 id={titleId} className="text-base font-semibold">{t('evaluation.experimentAnalytics.progress')}</h3>
        <button type="button" style={action} onClick={() => dialog.current?.close()}>{t('common.close')}</button>
      </header>
      <p className="mb-3 break-words text-sm text-foreground-muted">{task}</p>
      <dl className="divide-y divide-border border-y border-border text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <dt>{t('evaluation.experimentManagement.runStatus')}</dt>
          <dd>{status}{retrying && ` · ${t('evaluation.experimentAnalytics.retrying')}`}</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <dt>{t('evaluation.experimentAnalytics.progressTrace')}</dt>
          <dd>{row.traceId ? <Link href={'/trace/' + encodeURIComponent(row.traceId) + (row.executionSpanId ? '?spanId=' + row.executionSpanId : '')} className="text-primary hover:underline">
            {t('evaluation.experimentWorkspace.viewTrace')}
          </Link> : row.progress?.traceLinkPending ? t('evaluation.experimentWorkspace.traceLinkPending')
            : t('evaluation.experimentAnalytics.' + (agentRuns && active ? 'progressTracePending' : 'progressTraceMissing'))}</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <dt>{t('evaluation.experimentAnalytics.progressEvaluation')}</dt>
          <dd>{t('evaluation.experimentAnalytics.progressEvaluationCount', { scored, total: evaluatorCount, unscored: results.length - scored })}</dd>
        </div>
      </dl>
      {failure && <p role="alert" className="mt-3 break-words text-xs text-error">{errorMessage(new ApiRequestError(500, failure))}</p>}
      {!failure && state === 'failed' && <div className="mt-3"><ExecutionFailureNotice failure={caseExecutionFailure(row, results)}
        label={row.progress?.phase === 'evaluation' || row.progress?.phase === 'result' ? t('evaluation.ordinaryCaseProgress.evaluationFailed') : undefined} /></div>}
    </dialog>
  </>;
}

function SkillComparisonOverall({ comparison, results, finished }: {
  comparison: NonNullable<ExperimentReport['skillComparison']>;
  results: readonly ExperimentResult[];
  finished: boolean;
}) {
  const { t, localeTag } = useI18n();
  const { caseCount, executionCount, comparableCaseCount, scores } = skillComparisonScores(comparison.casePairs, results);
  const counts = [
    { label: t('evaluation.experimentAnalytics.skillComparisonCases'), value: caseCount },
    { label: t('evaluation.experimentAnalytics.skillComparisonExecutions'), value: executionCount },
    { label: t('evaluation.experimentAnalytics.skillComparisonComparableCases'), value: comparableCaseCount },
  ];
  const groups = [
    { label: t('evaluation.grayscaleEvaluation.aControl'), version: comparison.versionA, score: scores.a, accent: 'border-t-primary text-primary' },
    { label: t('evaluation.grayscaleEvaluation.bTreatment'), version: comparison.versionB, score: scores.b, accent: 'border-t-success text-success' },
  ];

  return <section className={box}>
    <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold">
      {t('evaluation.experimentAnalytics.skillComparisonOverall')}
    </h2>
    <div className="space-y-3 p-4">
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-foreground-secondary">
        {counts.map(({ label, value }) => <div key={label} className="flex items-baseline gap-1.5">
          <dt>{label}</dt>
          <dd className="font-semibold tabular-nums text-foreground">{value.toLocaleString(localeTag)}</dd>
        </div>)}
      </dl>
      <div className="grid gap-3 sm:grid-cols-2">
        {groups.map(({ label, version, score, accent }) => <article key={label}
          className={`rounded-xl border border-t-2 border-border bg-card p-4 ${accent}`}>
          <h3 className="text-sm font-semibold text-foreground">{label}
            {' · '}{version === null ? t('skillWorkbench.workbenchExperiments.withoutSkill') : `v${version}`}
          </h3>
          <p className="mt-2 flex items-baseline gap-2">
            <strong className="text-lg font-semibold tabular-nums">{scoreText(finished ? score : undefined, localeTag)}</strong>
            <span className="text-xs text-foreground-muted">{t('evaluation.experimentAnalytics.overallScore')}</span>
          </p>
        </article>)}
      </div>
    </div>
  </section>;
}

function SkillComparisonCases({ cases, results, evaluatorCount }: {
  cases: readonly ExperimentCaseRow[]; results: readonly ExperimentResult[]; evaluatorCount: number;
}) {
  const { t, localeTag } = useI18n();
  const groups = new Map<string, ExperimentCaseRow[]>();
  for (const row of cases) {
    if (!row.comparisonCaseId || !row.comparisonSide) continue;
    const group = groups.get(row.comparisonCaseId) ?? [];
    group.push(row);
    groups.set(row.comparisonCaseId, group);
  }
  if (!groups.size) return null;
  return <section className={box}>
    <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold">{t('evaluation.grayscaleEvaluation.aBCaseComparison')}</h2>
    <div className="divide-y divide-border">
      {[...groups].map(([id, group]) => <article key={id} className="space-y-2 p-4 text-sm">
        <h3 className="break-words font-medium">{group[0].input}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {group.map(row => {
            const label = t(row.comparisonSide === 'a' ? 'evaluation.grayscaleEvaluation.aControl' : 'evaluation.grayscaleEvaluation.bTreatment');
            const version = row.comparisonVersion === undefined
              ? t('skillWorkbench.workbenchExperiments.withoutSkill') : `v${row.comparisonVersion}`;
            const caseResults = results.filter(score => score.caseId === row.id);
            return <div key={row.id} className="min-w-0 space-y-1 rounded-md border border-border bg-background-secondary p-2.5">
              <p className="font-medium">{label} · {version}</p>
              <WorkbenchCaseProgress row={row} results={caseResults} evaluatorCount={evaluatorCount} agentRuns groupLabel={label} />
              {row.actualOutput && <p className="whitespace-pre-wrap break-words">{row.actualOutput}</p>}
              <WorkbenchTraceLinks row={row} results={caseResults} />
              {caseResults.map(score => <p key={score.evaluator.key + '@' + score.evaluator.version} className="break-words text-xs">
                {score.evaluator.key} · {score.status === 'scored' ? `${scoreText(effectiveExperimentScore(score), localeTag)} / 100` : score.reason}
              </p>)}
            </div>;
          })}
        </div>
      </article>)}
    </div>
  </section>;
}

export function ExperimentReportAnalytics({ projectId, report, revision, onChanged, initialCasePage, onOpenCase, summary, workbench }: {
  projectId: string; report: ExperimentReport; revision: number; onChanged: () => void;
  initialCasePage?: ExperimentCasePage;
  onOpenCase?: (caseId: string) => void;
  summary?: ReactNode;
  workbench?: Pick<WorkbenchExperiment, 'preset' | 'traceSource'> & { configuration: ReactNode; skillComparison?: boolean };
}) {
  const { t, localeTag } = useI18n();
  const { experiment, job, results } = report;
  const comparison = experiment.plan.mode === 'score_only' ? experiment.plan.comparison : undefined;
  const nativeWorkbench = isNativeWorkbenchExperiment(experiment.id);
  const skillComparison = Boolean(report.skillComparison || workbench?.skillComparison);
  const workbenchTrigger = nativeWorkbench && workbench?.preset === 'trigger';
  const [descriptors, setDescriptors] = useState<EvaluatorDescriptor[]>([]);
  const appendEvaluators = report.experiment.plan.mode === 'score_only' ? report.experiment.plan.evaluators : [];
  const [data, setData] = useState<ExperimentManagement>();
  const [caseRefresh, setCaseRefresh] = useState(0);
  const [error, setError] = useState('');
  const [append, setAppend] = useState(false);
  const [appendNotice, setAppendNotice] = useState('');
  const [cursors, setCursors] = useState<string[]>(initialCasePage?.page || initialCasePage?.focus ? [] : initialCasePage?.cursors ?? []);
  const [page, setPage] = useState(initialCasePage?.page ?? (initialCasePage?.cursors.length ?? 0) + 1);
  const [limit, setLimit] = useState(initialCasePage?.limit ?? 20);
  const [focus, setFocus] = useState(initialCasePage?.focus);
  const [highlightedCaseId, setHighlightedCaseId] = useState<string>();
  const focusRow = useRef<HTMLTableRowElement>(null);
  const watch = useEvaluationMutation();
  const cursor = cursors.at(-1);
  const currentPage = cursor ? cursors.length + 1 : data?.casePage ?? page;
  const casePage = casePageParams({ limit, cursors, ...(cursor ? {} : { page: currentPage }) });
  const embedded = Boolean(onOpenCase);
  const focusVisible = Boolean(focus && data?.cases.some(row => row.id === focus));

  useEffect(() => {
    if (!focus || !focusVisible) return;
    const scroll = window.setTimeout(() => {
      focusRow.current?.scrollIntoView({ block: 'center', behavior: 'auto' });
      setHighlightedCaseId(focus);
    }, 0);
    const clear = window.setTimeout(() => setHighlightedCaseId(undefined), 2500);
    return () => {
      window.clearTimeout(scroll);
      window.clearTimeout(clear);
    };
  }, [experiment.id, focus, focusVisible]);

  useEffect(() => {
    const request = new AbortController();
    api.listEvaluators(projectId, request.signal).then(({ items }) => {
      if (!request.signal.aborted) setDescriptors(items);
    }).catch(() => {});
    return () => request.abort();
  }, [projectId]);

  useEffect(() => {
    if (comparison && !embedded) return;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const next = await management.listCases(projectId, experiment.id,
          cursor ? { cursor, limit } : { page, limit, focusCaseId: focus }, request.signal);
        if (request.signal.aborted) return;
        setError('');
        if (cursor && !next.cases.length) {
          setData(undefined);
          setFocus(undefined);
          const previous = cursors.slice(0, -1);
          setCursors(previous);
          setPage(previous.length + 1);
          if (!embedded) replaceCasePageUrl({ cursors: previous, limit, ...(previous.length ? {} : { page: 1 }) });
          return;
        }
        setData(next);
        if (!cursor && next.casePage !== undefined && next.casePage !== page) {
          setPage(next.casePage);
          if (!embedded) replaceCasePageUrl({ cursors: [], page: next.casePage, limit, focus });
        }
        if ((!nativeWorkbench && (job?.state === 'queued' || job?.state === 'running')) || next.cases.some(row => row.retry?.state === 'queued' || row.retry?.state === 'running')) {
          timer = setTimeout(() => void read(), 1000);
        } else if (next.cases.some(row => row.progress?.traceLinkPending)) {
          timer = setTimeout(() => void read(), 5000);
        }
      } catch (failure) {
        if (!request.signal.aborted) {
          setError(errorMessage(failure));
          timer = setTimeout(() => void read(), 3000);
        }
      }
    }
    void read();
    return () => { request.abort(); clearTimeout(timer); };
  }, [projectId, experiment.id, cursor, cursors, limit, page, focus, embedded, comparison, nativeWorkbench, caseRefresh, revision, job?.completedCases, job?.state, report.traceLinksPending]);

  useEffect(() => {
    if (!data?.watchMode || job?.state === 'queued' || job?.state === 'running') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') onChanged();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [data?.watchMode, job?.state, onChanged]);

  if (experiment.plan.mode === 'benchmark') return null;
  const total = data?.caseTotal ?? job?.totalCases ?? (experiment.plan.mode === 'score_only' ? experiment.plan.evidence.length : undefined);
  const lastPage = total === undefined ? undefined : Math.max(1, Math.ceil(total / limit));
  const hasNextPage = cursor || !data?.casePage ? Boolean(data?.nextCursor) : lastPage !== undefined && currentPage < lastPage;
  const state = job?.state ?? experiment.state;
  const published = state === 'completed' || !nativeWorkbench && state === 'failed';
  const isTrajectory = (row: ExperimentResult) => isTrajectoryExperimentScore(row, descriptors);
  const cases = data?.cases ?? [];
  const english = localeTag === 'en';
  const actionsColumn = { ...pinned, width: english ? 240 : 192 };
  const pairs = experiment.plan.mode === 'score_only' ? experiment.plan.comparisonPairs ?? [] : [];
  const comparisonReport = comparison && <ComparisonReport projectId={projectId} id={experiment.id} modelA={comparison.modelA} modelB={comparison.modelB}
    casePage={casePage.toString()} descriptors={descriptors} published={published} pairs={pairs} results={published ? results : []} onOpenCase={onOpenCase} />;
  function show(nextPage: number, nextLimit = limit, nextCursors: string[] = []) {
    setData(undefined);
    setError('');
    setFocus(undefined);
    setPage(nextPage);
    setLimit(nextLimit);
    setCursors(nextCursors);
    if (!embedded) replaceCasePageUrl({ cursors: nextCursors, limit: nextLimit, ...(nextCursors.length ? {} : { page: nextPage }) });
  }

  if (comparison && !embedded) return <div className="space-y-3.5">{summary}{comparisonReport}</div>;

  return <div className="space-y-3.5">
    {workbench && <>
      <WorkbenchExperimentProgress report={report} cases={!error && currentPage === 1 && !hasNextPage ? data?.cases : undefined}
        trigger={workbenchTrigger} skillComparison={Boolean(skillComparison)}
        existingTraces={workbench.preset === 'use-case' && workbench.traceSource === 'existing'} />
      <section className={box}>
        <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold">{t('skillWorkbench.workbenchExperimentResult.frozenConfiguration')}</h2>
        <div className="grid gap-2 p-4 text-xs sm:grid-cols-3">{workbench.configuration}</div>
      </section>
    </>}
    {data?.watchMode && <section className="flex flex-wrap items-center gap-3 rounded-[10px] border px-4 py-3 text-xs"
      style={{ background: 'var(--tag-green-bg)', borderColor: 'var(--tag-green-fg)' }}>
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: 'var(--tag-green-fg)' }} />
      <strong style={{ color: 'var(--tag-green-fg)' }}>{t('evaluation.experimentParity.watching')}</strong>
      <p className="text-foreground-secondary">
        {experiment.plan.mode === 'score_only' && experiment.plan.watch
          ? t('evaluation.experimentParity.watchAgentMessage', { agent: experiment.plan.watch.agentName })
          : t('evaluation.experimentParity.watchMessage')}
      </p>
      <Button type="button" size="sm" variant="outline" className="ml-auto" disabled={watch.busy}
        style={{ borderColor: 'var(--tag-green-fg)', color: 'var(--tag-green-fg)' }}
        onClick={() => {
          const initialScoring = !nativeWorkbench && (job?.state === 'queued' || job?.state === 'running');
          if (!window.confirm(t('evaluation.experimentParity.' + (initialScoring ? 'stopWatchInitialConfirm' : 'stopWatchConfirm')))) return;
          void watch.run('stop-watch', async signal => {
            await management.stopWatch(projectId, experiment.id, signal);
            if (!signal.aborted) { setData(previous => previous && ({ ...previous, watchMode: false })); onChanged(); }
          });
        }}>{t('evaluation.experimentParity.' + (watch.busy ? 'stoppingWatch' : 'stopWatch'))}</Button>
      {watch.error && <p role="alert" className="w-full break-words text-error">{watch.error}</p>}
    </section>}
    {summary}
    {comparisonReport}
    {report.skillComparison && <SkillComparisonOverall comparison={report.skillComparison} results={results}
      finished={state === 'completed' || state === 'failed' || state === 'cancelled'} />}
    {!skillComparison && !workbenchTrigger && <ExperimentOverallScore total={total} score={published ? average(results) : undefined} />}
    {skillComparison && data && <SkillComparisonCases cases={cases} results={data.results} evaluatorCount={experiment.plan.evaluators.length} />}
    <section className={`${box} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold">{t('evaluation.experimentAnalytics.caseDetails')}</h2>
        {appendNotice && <span role="status" className="text-[11.5px] text-success">{appendNotice}</span>}
        {canAppendExperimentCases(experiment) && <button type="button" aria-haspopup="dialog"
          style={{ ...action, color: 'var(--primary)', borderColor: 'var(--primary)', fontWeight: 600 }}
          onClick={() => { setAppendNotice(''); setAppend(true); }}>+ {t('evaluation.experimentManagement.addCasesToThisExperiment')}</button>}
      </div>
      {append && canAppendExperimentCases(experiment) && <AddExperimentCasesDialog projectId={projectId} experiment={experiment}
        needsReference={descriptors.some(descriptor => descriptor.required.includes('reference') &&
          appendEvaluators.some(ref => ref.key === descriptor.key && ref.version === descriptor.version))}
        onClose={() => setAppend(false)}
        onAdded={message => { setAppendNotice(message); setAppend(false); onChanged(); }} />}
      {error && <p role="alert" className="break-words p-4 text-xs text-error">{error}</p>}
      {!data && !error && <p role="status" className="p-4 text-xs text-foreground-muted">{t('evaluation.experimentManagement.loadingCase')}</p>}
      {data && !cases.length && <p className="p-4 text-xs text-foreground-muted">{t('evaluation.experimentWorkspace.noScoresYet')}</p>}
      {focus && data && !focusVisible && <p role="status" className="border-t border-border px-4 py-2 text-sm text-foreground-secondary">
        {t('evaluation.experimentAnalytics.focusCaseUnavailable')}
      </p>}
      {cases.length > 0 && <div className="overflow-x-auto">
        <table className="table-fixed wrap-anywhere tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', minWidth: english ? 1340 : 1100 }}>
          {/* Keep elapsed time, incoming Trace links and changing actions from resizing adjacent columns. */}
          <colgroup>
            <col span={2} />
            <col style={{ width: english ? 244 : 190 }} />
            <col style={{ width: '14%' }} />
            <col span={3} style={{ width: english ? 116 : 72 }} />
            <col style={{ width: actionsColumn.width }} />
          </colgroup>
          <thead><tr>
            {['input', 'expected', 'progress', 'output', 'overallScore', 'resultScore', 'trajectoryScore', 'actions'].map(key =>
              <th scope="col" key={key} style={key === 'actions' ? { ...head, ...actionsColumn, zIndex: 2, textAlign: 'center' }
                : { ...head, whiteSpace: 'normal' }}>{t('evaluation.experimentAnalytics.' + key)}</th>)}
          </tr></thead>
          <tbody>{cases.map(row => {
            const caseResults = data?.results.filter(item => item.caseId === row.id) ?? [];
            const adjusted = caseResults.filter(result => result.status === 'scored' && result.humanScore != null).length;
            return <tr key={row.id} ref={row.id === focus ? focusRow : undefined} style={{
              scrollMarginBlock: 80, background: row.id === focus && row.id === highlightedCaseId ? 'var(--background-secondary)' : undefined,
            }}>
              <td style={cell} title={row.input}>
                {(comparison || skillComparison) && row.comparisonSide && <span className="mr-1.5 font-semibold text-primary">
                  {skillComparison
                    ? t(row.comparisonSide === 'a' ? 'evaluation.grayscaleEvaluation.aControl' : 'evaluation.grayscaleEvaluation.bTreatment')
                    : t(row.comparisonSide === 'a' ? 'evaluation.experimentAutomatic.modelA' : 'evaluation.experimentAutomatic.modelB')}
                  {skillComparison && (' · ' + (row.comparisonVersion === undefined
                    ? t('skillWorkbench.workbenchExperiments.withoutSkill') : `v${row.comparisonVersion}`))}
                </span>}
                {truncate(row.input || row.id, 80)}
              </td>
              <td style={cell} title={row.expectedOutput}>{row.expectedOutput
                ? truncate(row.expectedOutput, 60) : <span className="text-[11px] text-foreground-muted">{t('evaluation.experimentParity.referenceMissing')}</span>}</td>
              <td style={cell}>{nativeWorkbench || experiment.plan.mode === 'benchmark' ? <WorkbenchCaseProgress row={row} results={caseResults}
                evaluatorCount={experiment.plan.mode === 'benchmark' ? 1 : experiment.plan.evaluators.length}
                agentRuns={experiment.plan.mode !== 'score_only'} /> : <OrdinaryCaseProgress row={row} results={caseResults}
                  descriptors={descriptors} evaluators={experiment.plan.evaluators} existing={experiment.plan.mode === 'score_only'}
                  device={experiment.plan.mode === 'device_execute_then_score' || (experiment.plan.mode === 'execute_then_score' && experiment.plan.executionTarget === 'device')}
                  refreshError={error} onRefresh={() => setCaseRefresh(value => value + 1)} />}</td>
              <td style={{ ...cell, color: 'var(--foreground-secondary)' }} title={row.actualOutput}>
                {row.actualOutput ? truncate(row.actualOutput, 80) : !row.traceId && '—'}
                {nativeWorkbench && !workbenchTrigger ? <WorkbenchTraceLinks row={row} results={caseResults} /> :
                  row.traceId && (workbench || !row.actualOutput) &&
                  <Link className={`text-primary hover:underline ${row.actualOutput ? 'mt-1 block' : ''}`}
                    href={'/trace/' + encodeURIComponent(row.traceId) + (row.executionSpanId ? '?spanId=' + row.executionSpanId : '')}>{t('evaluation.experimentWorkspace.viewTrace')}</Link>}
              </td>
              <td style={{ ...cell, fontWeight: 700 }}>{scoreText(average(caseResults), localeTag)}
                {adjusted > 0 && <span className="ml-1 text-[10px] font-semibold text-warning"
                  title={t('evaluation.experimentAnalytics.humanScoreTitle', { count: adjusted })}>{t('evaluation.experimentAnalytics.humanScore')}</span>}
              </td>
              <td style={cell}>{scoreText(average(caseResults.filter(item => !isTrajectory(item))), localeTag)}</td>
              <td style={cell}>{scoreText(average(caseResults.filter(isTrajectory)), localeTag)}</td>
              <td style={{ ...cell, ...actionsColumn }}>
                <CaseActions projectId={projectId} experimentId={experiment.id} row={row} casePage={casePage.toString()} onOpenCase={onOpenCase}
                  retryable={nativeWorkbench ? Boolean(row.comparisonSide && (row.state === 'completed' || row.state === 'failed') &&
                    job?.state !== 'running' && job?.state !== 'queued') : row.state === 'failed' || caseResults.some(item => item.status === 'unscored')}
                  onChanged={onChanged} />
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {data && (!embedded || currentPage > 1 || hasNextPage) && <ExperimentReportPagination
        page={currentPage} limit={limit} total={total} lastPage={lastPage} hasNextPage={hasNextPage}
        onLimit={size => show(1, size)} onPage={page => {
          if (page < currentPage) show(page, limit, cursors.slice(0, -1));
          else if (!cursor) show(page);
          else if (data.nextCursor) show(page, limit, [...cursors, data.nextCursor]);
        }} />}
    </section>
  </div>;
}

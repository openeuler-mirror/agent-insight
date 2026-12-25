'use client';

import Link from 'next/link';
import { Check, ChevronRight, Circle, CircleAlert, ExternalLink, LoaderCircle, Minus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import type { ExperimentCaseRow } from '@/lib/api/modules/evaluation/experiment-management';
import type { EvaluatorDescriptor, EvaluatorRef, ExperimentResult } from '@/lib/api/modules/evaluation/evaluation';
import { caseExecutionFailure, evaluatorFailureMessage, ordinaryCaseTimeline } from '@/lib/modules/evaluation/experiment-case-progress';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { ExecutionFailureNotice } from './ExperimentCaseDetail';
import { evaluatorLabels } from './EvaluatorCatalog';
import { action } from './ExperimentReportPresentation';

const copy = 'evaluation.ordinaryCaseProgress.';
const icons = { completed: Check, failed: CircleAlert, running: LoaderCircle, pending: Circle, waiting: Circle,
  cancelled: Minus, skipped: Minus, unreached: Circle, unknown: Minus };

export function OrdinaryCaseProgress({ row, results, evaluators, descriptors, existing, device, refreshError, onRefresh }: {
  row: ExperimentCaseRow; results: readonly ExperimentResult[]; evaluators: readonly EvaluatorRef[];
  descriptors: readonly EvaluatorDescriptor[]; existing: boolean; device: boolean; refreshError?: string; onRefresh?: () => void;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const { state, terminal, trace, steps, savedResults } = ordinaryCaseTimeline(row, results, existing, device);
  const progress = row.progress;
  useEffect(() => {
    if (!open || terminal || !progress) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, terminal, progress?.startedAt]);
  const end = terminal ? (state === 'completed' || progress?.failed || row.failure ? Date.parse(progress?.updatedAt ?? '') : NaN) : open ? now : Date.now();
  const seconds = Math.max(0, Math.floor((end - Date.parse(progress?.startedAt ?? '')) / 1000));
  const interrupted = progress && !progress.failed && !row.failure && state === 'failed';
  const status = interrupted ? t(copy + 'interrupted') : row.notStarted && terminal ? t('evaluation.harborReport.step.unreached') :
    t('evaluation.experimentWorkspace.' + (state === 'cancelled' ? 'canceled' : state));
  const Icon = row.notStarted && terminal ? Minus : state === 'running' ? LoaderCircle : state === 'failed' ? CircleAlert :
    state === 'completed' ? Check : state === 'cancelled' ? Minus : Circle;
  const attemptLabel = t(copy + (row.retry ? 'retry' : existing ? 'existing' : 'current'));
  const title = row.input || row.id;
  const labels = evaluatorLabels(t);
  const failedEvaluation = steps.some(step => step.stage === 'evaluation' && step.state === 'failed');
  const details = (progress?.evaluators ?? row.retry?.evaluators ?? evaluators).map(ref => {
    const matches = (other: EvaluatorRef) => other.key === ref.key && other.version === ref.version;
    const result = savedResults.find(item => matches(item.evaluator));
    const tracked = progress?.evaluators.find(matches)?.state;
    const failureCode = result?.status === 'unscored' ? result.failureCode : undefined;
    const status = failureCode ? 'failed' : result?.status ?? (tracked === 'pending' && terminal ? 'unreached' :
      tracked === 'running' && terminal ? progress?.failed ? 'failed' : 'unknown' : tracked)
      ?? (terminal ? row.notStarted ? 'unreached' : 'unknown' : 'pending');
    const storedName = result?.evidence?.evaluatorName;
    const name = labels[ref.key]?.name ?? descriptors.find(matches)?.name ?? (typeof storedName === 'string' ? storedName : ref.key);
    const reason = result?.status === 'unscored' ? evaluatorFailureMessage(t, failureCode, result.reason) : undefined;
    return { ref, status, name, reason };
  });
  const completed = details.filter(item => item.status === 'scored' || item.status === 'unscored').length;
  return <>
    <button type="button" aria-haspopup="dialog" aria-label={t('evaluation.harborReport.openProgress', { task: title })}
      className="rounded-md text-left" onClick={() => { setNow(Date.now()); dialog.current?.showModal(); setOpen(true); onRefresh?.(); }}>
      <span className="flex items-center gap-2">
      <Icon aria-hidden className={'size-4 shrink-0 ' + (state === 'running' ? 'motion-safe:animate-spin' : state === 'failed' ? 'text-error' : '')} />
      {status}<ChevronRight aria-hidden className="size-3" /></span>
      <span className="mt-1 block text-xs text-foreground-muted">{attemptLabel}{Number.isFinite(seconds) && ` · ${t(copy + 'elapsed', { seconds })}`}</span>
    </button>
    <dialog ref={dialog} aria-labelledby={titleId} onClose={() => setOpen(false)}
      className="m-auto max-h-[85vh] w-[calc(100%-2rem)] max-w-[512px] overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/45">
      <header className="mb-3 flex items-center justify-between gap-2">
        <h3 id={titleId} className="text-base font-semibold">{t('evaluation.experimentAnalytics.progress')}</h3>
        <button type="button" style={action} onClick={() => dialog.current?.close()}>{t('common.close')}</button>
      </header>
      <p className="mb-3 max-h-24 overflow-auto break-words text-sm text-foreground-secondary">{title}</p>
      <div className="space-y-1 border-y border-border py-3 text-sm">
        <div className="flex justify-between gap-3"><strong>{status}</strong>
          {Number.isFinite(seconds) && <span>{t(copy + 'elapsed', { seconds })}</span>}</div>
        <p className="text-xs text-foreground-muted">{attemptLabel}</p>
        {progress && <p className="text-xs text-foreground-muted">{t(copy + 'updated', { time: new Date(progress.updatedAt).toLocaleString(localeTag) })}</p>}
        {refreshError && <p role="alert" className="text-xs text-warning">{refreshError}</p>}
        {row.retry?.error ? <p role="alert" className="text-xs text-error">{errorMessage(new ApiRequestError(500, row.retry.error))}</p> :
          state === 'failed' && !row.notStarted && !interrupted && <ExecutionFailureNotice failure={caseExecutionFailure(row, savedResults)}
            label={failedEvaluation ? t(copy + 'evaluationFailed') : undefined} />}
      </div>
      <ol className="divide-y divide-border">{steps.map(step => {
        const StepIcon = icons[step.state];
        return <li key={step.stage} className="flex items-start gap-3 py-3 text-sm">
          <StepIcon aria-hidden className={'mt-0.5 size-4 shrink-0 ' + (step.state === 'completed' ? 'text-success' : step.state === 'failed' ? 'text-error' :
            step.state === 'running' ? 'text-primary motion-safe:animate-spin' : 'text-foreground-muted')} />
          <div className="min-w-0 flex-1"><div className="flex justify-between gap-3"><span>{t(copy + step.stage)}</span>
            <span className="text-xs text-foreground-muted">{t(copy + 'state.' + step.state)}</span></div>
            {step.stage === (existing ? 'trace' : 'agent') && trace && <Link href={'/trace/' + encodeURIComponent(trace)} target="_blank" rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline">{t('evaluation.experimentWorkspace.viewTrace')}<ExternalLink aria-hidden className="size-3" /></Link>}
            {step.stage === 'evaluation' && details.length > 0 && <details className="mt-1 text-xs text-foreground-secondary">
              <summary className="cursor-pointer">{t(copy + 'evaluatorCount', { completed, total: details.length })}</summary>
              <ul className="mt-1.5 space-y-1">{details.map(item => <li key={item.ref.key + '@' + item.ref.version}>
                {item.name} · {t(copy + 'state.' + item.status)}{item.reason && <p>{item.reason}</p>}
              </li>)}</ul>
            </details>}
          </div>
        </li>;
      })}</ol>
    </dialog>
  </>;
}

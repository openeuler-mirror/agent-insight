'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createEvaluationRequests } from '@/lib/api/modules/evaluation/evaluation-requests';
import type { EvaluationJobResult, EvaluationJobStatus } from '@/lib/api/modules/evaluation/evaluation-requests';
import type { TraceCaseSource } from '@/lib/api/modules/evaluation/dataset-backflow';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationRequests();
const running = ['queued', 'running', 'cancel_requested'];
const states = (t: Translate) => ({ queued: t('evaluation.traceRejudgePanel.submitted'), running: t('evaluation.traceRejudgePanel.scoring'), cancel_requested: t('evaluation.traceRejudgePanel.stopping'), cancelled: t('evaluation.traceRejudgePanel.stopped'), succeeded: t('evaluation.traceRejudgePanel.scoringComplete'), failed: t('evaluation.traceRejudgePanel.scoringFailed') });
function failureMessage(error: EvaluationJobStatus['error']) {
  return error ? errorMessage(new ApiRequestError(500, error)) : '';
}

export function TraceRejudgePanel({ projectId, trace }: { projectId: string; trace: TraceCaseSource }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<EvaluationJobStatus[]>();
  const [selected, setSelected] = useState<string>();
  const [status, setStatus] = useState<EvaluationJobStatus>();
  const [results, setResults] = useState<{ items: EvaluationJobResult[]; nextCursor?: string }>();
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [refresh, reload] = useState(0);
  const controller = useRef<AbortController>(undefined);
  const key = useRef<string>(undefined);
  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!open) return;
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const tasks = await api.evaluationJobs(projectId, trace.traceId, active.signal);
        if (active.signal.aborted) return;
        setItems(tasks.items);
        if (selected) {
          const task = await api.getJob(projectId, selected, active.signal);
          if (active.signal.aborted) return;
          setStatus(task);
          if (task.state === 'succeeded' || task.state === 'failed') {
            const page = await api.results(projectId, selected, undefined, active.signal);
            if (!active.signal.aborted) setResults(page);
          } else if (running.includes(task.state)) {
            timer = setTimeout(() => void load(), 1500);
          }
        } else if (tasks.items.length) timer = setTimeout(() => void load(), 2500);
        if (!active.signal.aborted) setReadError('');
      } catch (reason) { if (!active.signal.aborted) setReadError(errorMessage(reason)); }
    }
    void load();
    return () => { active.abort(); clearTimeout(timer); };
  }, [open, projectId, trace.traceId, selected, refresh]);

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setLoading(true);
    setError('');
    try { await action(active.signal); }
    catch (failure) { if (!active.signal.aborted) setError(errorMessage(failure)); }
    finally {
      controller.current = undefined;
      if (!active.signal.aborted) setLoading(false);
    }
  }

  return <details className="rounded-md border border-border p-3 text-sm" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{t('evaluation.traceRejudgePanel.reEvaluateResult')}</summary>
    <p className="mt-2 text-xs text-foreground-muted">{t('evaluation.traceRejudgePanel.scoreThisTraceAgainUsingIts')}</p>
    <div className="my-2 flex gap-2">
      <Button type="button" size="sm" disabled={loading || !!status && running.includes(status.state)}
        onClick={() => void perform(async signal => {
          key.current ??= crypto.randomUUID();
          const id = await api.submitRejudge(projectId, trace, key.current, signal);
          if (signal.aborted) return;
          key.current = undefined;
          setStatus(undefined);
          setResults(undefined);
          setSelected(id);
        })}>{t('evaluation.traceRejudgePanel.scoreAgain')}</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => reload(value => value + 1)}>{t('evaluation.traceRejudgePanel.refreshJobs')}</Button>
    </div>
    {readError && <p role="alert" className="break-words text-error">{readError}</p>}
    {error && <p role="alert" className="break-words text-error">{error}</p>}
    {!items && !readError && <p role="status" className="text-foreground-muted">{t('evaluation.traceRejudgePanel.loadingRelatedJobs')}</p>}
    <ul className="space-y-1">{items?.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="link" size="sm" className="px-0" onClick={() => {
        setSelected(item.id); setResults(undefined); setStatus(undefined);
      }}>{item.id}</Button>
      <span>{states(t)[item.state]}</span>
      {item.state !== 'cancel_requested' && <Button type="button" variant="outline" size="sm" disabled={loading}
        onClick={() => void perform(async signal => {
          await api.cancel(projectId, item.id, signal);
          if (!signal.aborted) { setSelected(item.id); reload(value => value + 1); }
        })}>{t('evaluation.traceRejudgePanel.cancelJob')}</Button>}
    </li>)}</ul>
    {status && <p role="status" className="break-words">{states(t)[status.state]} · {status.completedCases} / {status.totalCases}</p>}
    {status?.error && <p role="alert" className="break-words text-error">{failureMessage(status.error)}</p>}
    {results && <ul className="space-y-1">{results.items.map(item => <li className="break-words" key={JSON.stringify([item.caseId, item.evaluator])}>
      {item.caseId} · {item.evaluator.key} · {'score' in item ? item.score : failureMessage(item.error)}
    </li>)}</ul>}
    {selected && results?.nextCursor && <Button type="button" size="sm" variant="outline" disabled={loading}
      onClick={() => void perform(async signal => {
        const page = await api.results(projectId, selected, results.nextCursor, signal);
        if (!signal.aborted) setResults(previous => ({ items: [...(previous?.items ?? []), ...page.items], nextCursor: page.nextCursor }));
      })}>{t('evaluation.traceRejudgePanel.loadMoreScoringResults')}</Button>}
  </details>;
}

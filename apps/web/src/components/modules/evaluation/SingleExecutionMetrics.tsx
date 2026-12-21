'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createFaultHistoryClient, type ObservedExecution } from '@/lib/api/modules/observation/fault-history';
import { createEvaluationRequests, type EvaluationJobResult } from '@/lib/api/modules/evaluation/evaluation-requests';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { cn } from '@/lib/shared/utils';
import { ScoringEvidence } from './ScoringEvidence';

const archive = createFaultHistoryClient();
const evaluation = createEvaluationRequests();
const card = 'rounded-[10px] border border-border bg-card';
const scoreRefreshMs = 1500;

function scoringInProgress(record?: ObservedExecution) {
  return Boolean(record?.rejudgeJobId) && (record?.rejudgeState === 'queued' || record?.rejudgeState === 'running' ||
    (record?.rejudgeState === undefined && record?.status === 'evaluating'));
}

function qualityTone(value?: number) {
  if (value === undefined) return 'text-foreground-muted';
  const percent = Math.round(value * 100);
  return percent >= 80 ? 'text-success' : percent >= 50 ? 'text-warning' : 'text-error';
}

function publicScoringError(error: NonNullable<ObservedExecution['rejudgeError']>) {
  return errorMessage(new ApiRequestError(500, error));
}

export function SingleExecutionMetrics({ projectId, taskId }: { projectId: string; taskId: string }) {
  const { t, localeTag } = useI18n();
  const [state, setState] = useState<{ record?: ObservedExecution; error?: string }>();
  const [scoring, setScoring] = useState<{ jobId: string; items: EvaluationJobResult[] } | { jobId: string; error: string }>();
  const [refresh, setRefresh] = useState(0);
  const record = state?.record;
  const jobId = record?.rejudgeJobId;
  const jobState = jobId ? record?.rejudgeState : undefined;
  const pending = scoringInProgress(record);
  const stopped = jobState === 'failed' || jobState === 'cancelled';

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const current = await archive.detail(projectId, { taskId }, signal);
        if (signal.aborted) return;
        setState({ record: current });
        if (scoringInProgress(current)) timer = setTimeout(() => void load(), scoreRefreshMs);
      } catch (error) {
        if (!signal.aborted) setState({ error: errorMessage(error) });
      }
    }
    void load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [projectId, taskId, refresh]);

  useEffect(() => {
    if (!jobId || pending || stopped) return;
    const active = new AbortController();
    evaluation.results(projectId, jobId, undefined, active.signal).then(page => {
      if (!active.signal.aborted) setScoring({ jobId, items: page.items });
    }).catch(error => {
      if (!active.signal.aborted) setScoring({ jobId, error: errorMessage(error) });
    });
    return () => active.abort();
  }, [projectId, jobId, pending, stopped, refresh]);

  const currentScoring = !pending && !stopped && scoring?.jobId === jobId ? scoring : undefined;
  const results = currentScoring && 'items' in currentScoring ? currentScoring.items : undefined;
  const resultsError = currentScoring && 'error' in currentScoring ? currentScoring.error : undefined;
  const loadingBreakdown = Boolean(jobId && !pending && !stopped && !currentScoring);
  const title = t('nav.evalMetrics') + ' · ' + t('evaluation.singleExecution.title');
  const back = <Button asChild size="sm" variant="outline"><Link href="/metrics">{t('evaluation.evaluatorDetail.backToEvaluators')}</Link></Button>;
  const retry = <Button size="sm" variant="outline" type="button" onClick={() => setRefresh(value => value + 1)}>{t('evaluation.experimentWorkspace.refresh')}</Button>;
  const number = (value?: number) => typeof value === 'number' ? value.toLocaleString(localeTag, { maximumFractionDigits: 2 }) : '—';
  const percentage = (value?: number) => typeof value === 'number'
    ? value.toLocaleString(localeTag, { style: 'percent', maximumFractionDigits: 0 }) : '—';
  const status = record ? {
    evaluating: { label: t('evaluation.experimentWorkspace.running'), tone: 'text-primary' },
    passed: { label: t('evaluation.experimentWorkspace.success'), tone: 'text-success' },
    failed: { label: t('evaluation.experimentWorkspace.failed'), tone: 'text-error' },
    unscored: { label: t('evaluation.singleExecution.notScored'), tone: 'text-foreground-muted' },
  }[record.status] : undefined;
  const quality = record ? [
    ['accuracy', percentage(record.answerScore), qualityTone(record.answerScore)],
    ['skillRecall', percentage(record.skillTriggerRate), qualityTone(record.skillTriggerRate)],
    ['skillsUsed', typeof record.skills?.length === 'number' ? number(record.skills.length) : '—'],
    ['skillScore', percentage(record.skillScore)],
  ] : [];
  const performance = record ? [
    ['latency', formatDurationMs(record.latencyMs, localeTag)],
    ['tokens', number(record.tokens)],
    ['cost', typeof record.cost === 'number' ? record.cost.toLocaleString(localeTag, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }) : '—'],
    ['modelCalls', number(record.llmCalls)],
    ['toolCalls', number(record.toolCallCount)],
    ['toolErrors', number(record.toolCallErrorCount), (record.toolCallErrorCount ?? 0) > 0 ? 'text-error' : 'text-foreground-muted'],
  ] : [];
  return <>
    <WorkspaceTopBar title={title} actions={back} />
    <div className="mx-auto w-full max-w-[1180px] space-y-3.5 px-[22px] py-5">
      {!state && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.singleExecution.loading')}</p>}
      {state?.error && <p role="alert" className={`${card} flex flex-wrap gap-2 p-4 text-sm text-error`}>{state.error}{retry}</p>}
      {state && !state.error && !record && <p role="status" className={`${card} p-4 text-sm`}>{t('evaluation.singleExecution.notFound', { taskId })}</p>}
      {record && <>
        <header className={`${card} flex flex-wrap items-center gap-3.5 px-[18px] py-3.5`}>
          <div className="min-w-0 grow">
            <div className="font-mono text-[11px] text-foreground-muted">{taskId} · <time dateTime={record.timestamp}>{new Date(record.timestamp).toLocaleString(localeTag)}</time></div>
            <h2 className="mt-1 truncate text-sm font-medium">{record.input || '—'}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm"><Link href={'/skill-eval/trajectory?' + new URLSearchParams({ taskId })}>
              {t('evaluation.singleExecution.skillDiagnosis')}
            </Link></Button>
            {record.traceId && <>
              <Button asChild variant="outline" size="sm"><Link href={'/trace/' + encodeURIComponent(record.traceId)}>
                {t('evaluation.experimentWorkspace.viewTrace')}
              </Link></Button>
              <Button asChild variant="outline" size="sm"><Link href={'/trace/' + encodeURIComponent(record.traceId) + '#trace-rejudge'}>
                {t('evaluation.traceRejudgePanel.reEvaluateResult')}
              </Link></Button>
            </>}
          </div>
        </header>
        <dl className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
          {([
            ['platform', record.framework ?? record.platform ?? '—'], ['model', record.model ?? '—'],
            ['status', status?.label, status?.tone], ['label', record.label],
          ] as const).map(([key, value, tone]) => value && <div key={key} className="flex gap-1">
            <dt className="text-foreground-muted">{t('evaluation.singleExecution.' + key)}</dt><dd className={cn('font-medium', tone)}>{value}</dd>
          </div>)}
        </dl>
        {([['quality', quality], ['performance', performance]] as const).map(([section, metrics]) => <section className="space-y-2" key={section}>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground-secondary">{t('evaluation.singleExecution.' + section)}</h2>
          <dl className={cn('grid grid-cols-2 gap-2 sm:grid-cols-3', section === 'quality' ? 'xl:grid-cols-4' : 'xl:grid-cols-6')}>
            {metrics.map(([key, value, tone]) => <div key={key} className={`${card} px-3.5 py-2.5`}>
              <dt className="mb-1 text-[10.5px] uppercase tracking-wider text-foreground-muted">{t('evaluation.singleExecution.' + key)}</dt>
              <dd className={cn('font-mono text-lg font-semibold tabular-nums', tone)}>{value}</dd>
            </div>)}
          </dl>
        </section>)}
        {(record.inputTokens !== undefined || record.outputTokens !== undefined) && <p className="text-xs text-foreground-muted">
          {t('evaluation.singleExecution.tokenSplit', { input: number(record.inputTokens), output: number(record.outputTokens) })}
        </p>}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground-secondary">{t('evaluation.singleExecution.breakdown')}</h2>
          {pending && <p role="status" className={`${card} p-4 text-xs text-foreground-muted`}>
            {t(jobState === 'queued' ? 'evaluation.traceRejudgePanel.submitted' : 'evaluation.traceRejudgePanel.scoring')}
          </p>}
          {loadingBreakdown && <p role="status" className={`${card} p-4 text-xs text-foreground-muted`}>{t('evaluation.singleExecution.loadingBreakdown')}</p>}
          {jobState === 'failed' && <p role="alert" className={`${card} break-words p-4 text-xs text-error`}>
            {record.rejudgeError ? publicScoringError(record.rejudgeError) : t('evaluation.traceRejudgePanel.scoringFailed')}
          </p>}
          {jobState === 'cancelled' && <p role="status" className={`${card} p-4 text-xs text-foreground-muted`}>{t('evaluation.traceRejudgePanel.stopped')}</p>}
          {resultsError && <div role="alert" className={`${card} flex flex-wrap items-center gap-2 break-words p-4 text-xs text-error`}>{resultsError}{retry}</div>}
          {!pending && !loadingBreakdown && !stopped && !results?.length && !resultsError &&
            <p className={`${card} border-dashed p-4 text-xs text-foreground-muted`}>{t('evaluation.singleExecution.noBreakdown')}</p>}
          {!!results?.length && <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[540px] text-left text-xs" aria-label={t('evaluation.singleExecution.breakdown')}>
              <thead className="bg-background-secondary text-foreground-muted"><tr>
                <th scope="col" className="px-3 py-2">{t('evaluation.singleExecution.resultEvaluator')}</th>
                <th scope="col" className="px-3 py-2 text-center">{t('evaluation.scoringPoints.score')}</th>
                <th scope="col" className="px-3 py-2 text-center">{t('evaluation.singleExecution.scoreRange')}</th>
                <th scope="col" className="px-3 py-2">{t('evaluation.scoringPoints.explanation')}</th>
              </tr></thead>
              <tbody>{results.map(item => <tr className="border-t border-border align-top" key={JSON.stringify([item.caseId, item.evaluator])}>
                <th scope="row" className="px-3 py-2 font-medium">
                  {item.evaluator.key}<span className="ml-2 font-mono text-foreground-muted">{item.evaluator.version}</span>
                </th>
                {'score' in item ? <>
                  <td className="px-3 py-2 text-center font-mono font-semibold tabular-nums">{number(item.score)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-center font-mono tabular-nums text-foreground-muted">{number(item.minimum)} – {number(item.maximum)}</td>
                  <td className="min-w-40 px-3 py-2">{item.evidence ? <ScoringEvidence evaluatorId={item.evaluator.key} evidence={item.evidence} traceId={record.traceId} /> : '—'}</td>
                </> : <td colSpan={3} className="break-words px-3 py-2 text-error">{publicScoringError(item.error)}</td>}
              </tr>)}</tbody>
            </table>
          </div>}
        </section>
      </>}
    </div>
  </>;
}

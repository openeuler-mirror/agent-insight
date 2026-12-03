'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/provider';
import { createFaultHistoryClient, type ObservedExecution } from '@/lib/api/fault-history';
import { createEvaluationRequests, type EvaluationJobResult } from '@/lib/api/evaluation-requests';
import { errorMessage } from '@/lib/api/observation';
import { ScoringEvidence } from './ScoringEvidence';

const archive = createFaultHistoryClient();
const evaluation = createEvaluationRequests();
const card = 'rounded-[10px] border border-border bg-card';

export function SingleExecutionMetrics({ projectId, taskId }: { projectId: string; taskId: string }) {
  const { t, localeTag } = useI18n();
  const [state, setState] = useState<{ record?: ObservedExecution } | { error: string }>();
  const [results, setResults] = useState<EvaluationJobResult[]>();
  const [resultsError, setResultsError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    archive.detail(projectId, { taskId }, signal).then(record => {
      if (signal.aborted) return;
      setState({ record });
      setResults(undefined);
      setResultsError('');
      if (!record?.rejudgeJobId) return;
      evaluation.results(projectId, record.rejudgeJobId, undefined, signal).then(page => {
        if (!signal.aborted) { setResults(page.items); setResultsError(''); }
      }).catch(error => {
        if (!signal.aborted) setResultsError(errorMessage(error));
      });
    }).catch(error => { if (!signal.aborted) setState({ error: errorMessage(error) }); });
    return () => request.abort();
  }, [projectId, taskId, refresh]);
  const title = t('nav.evalMetrics') + ' · ' + t('evaluation.singleExecution.title');
  const back = <Button asChild size="sm" variant="outline"><Link href="/metrics">{t('evaluation.evaluatorDetail.backToEvaluators')}</Link></Button>;
  const retry = <Button size="sm" variant="outline" type="button" onClick={() => setRefresh(value => value + 1)}>{t('evaluation.experimentWorkspace.refresh')}</Button>;
  const record = state && 'record' in state ? state.record : undefined;
  const number = (value?: number) => typeof value === 'number' ? value.toLocaleString(localeTag, { maximumFractionDigits: 2 }) : '—';
  const percentage = (value?: number) => typeof value === 'number'
    ? value.toLocaleString(localeTag, { style: 'percent', maximumFractionDigits: 1 }) : '—';
  const status = record ? ({
    evaluating: t('evaluation.experimentWorkspace.running'), passed: t('evaluation.experimentWorkspace.success'),
    failed: t('evaluation.experimentWorkspace.failed'), unscored: t('evaluation.singleExecution.notScored'),
  })[record.status] : undefined;
  const quality = record ? [
    ['accuracy', percentage(record.answerScore)],
    ['skillRecall', percentage(record.skillTriggerRate)],
    ['skillsUsed', typeof record.skills?.length === 'number' ? number(record.skills.length) : '—'],
    ['skillScore', percentage(record.skillScore)],
  ] : [];
  const performance = record ? [
    ['latency', typeof record.latencyMs === 'number' ? number(record.latencyMs) + ' ms' : '—'],
    ['tokens', number(record.tokens)],
    ['cost', typeof record.cost === 'number' ? record.cost.toLocaleString(localeTag, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }) : '—'],
    ['modelCalls', number(record.llmCalls)],
    ['toolCalls', number(record.toolCallCount)],
    ['toolErrors', number(record.toolCallErrorCount)],
  ] : [];
  return <>
    <WorkspaceTopBar title={title} actions={back} />
    <div className="mx-auto w-full max-w-[1180px] space-y-3.5 px-[22px] py-5">
      {!state && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.singleExecution.loading')}</p>}
      {state && 'error' in state && <p role="alert" className={`${card} flex flex-wrap gap-2 p-4 text-sm text-error`}>{state.error}{retry}</p>}
      {state && 'record' in state && !record && <p role="status" className={`${card} p-4 text-sm`}>{t('evaluation.singleExecution.notFound', { taskId })}</p>}
      {record && <>
        <header className={`${card} flex flex-wrap items-center gap-3.5 px-[18px] py-3.5`}>
          <div className="min-w-0 grow">
            <div className="font-mono text-[11px] text-foreground-muted">{taskId} · <time dateTime={record.timestamp}>{new Date(record.timestamp).toLocaleString(localeTag)}</time></div>
            <h2 className="mt-1 truncate text-sm font-medium">{record.input || '—'}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm"><Link href={'/skill-eval?' + new URLSearchParams({ taskId })}>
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
            ['platform', record.framework ?? record.platform], ['model', record.model], ['status', status], ['label', record.label],
          ] as const).map(([key, value]) => value && <div key={key} className="flex gap-1">
            <dt className="text-foreground-muted">{t('evaluation.singleExecution.' + key)}</dt><dd>{value}</dd>
          </div>)}
        </dl>
        {([['quality', quality], ['performance', performance]] as const).map(([section, metrics]) => <section className="space-y-2" key={section}>
          <h2 className="text-sm font-semibold">{t('evaluation.singleExecution.' + section)}</h2>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            {metrics.map(([key, value]) => <div key={key} className={`${card} px-3 py-2.5`}>
              <dt className="text-[11px] text-foreground-muted">{t('evaluation.singleExecution.' + key)}</dt><dd className="text-xl font-semibold tabular-nums">{value}</dd>
            </div>)}
          </dl>
        </section>)}
        {(record.inputTokens !== undefined || record.outputTokens !== undefined) && <p className="text-xs text-foreground-muted">
          {t('evaluation.singleExecution.tokenSplit', { input: number(record.inputTokens), output: number(record.outputTokens) })}
        </p>}
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">{t('evaluation.singleExecution.breakdown')}</h2>
          {resultsError && <p role="alert" className="break-words text-xs text-error">{resultsError}</p>}
          {!results?.length && !resultsError && <p className={`${card} p-4 text-xs text-foreground-muted`}>{t('evaluation.singleExecution.noBreakdown')}</p>}
          {results && results.length > 0 && <ul className={`${card} divide-y divide-border p-1 text-xs`}>
            {results.map(item => <li className="space-y-2 px-3 py-2" key={JSON.stringify([item.caseId, item.evaluator])}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span>{item.evaluator.key} · {item.evaluator.version}</span>
                {'score' in item ? <strong>{number(item.score)}</strong> : <span className="text-error">{item.error.message} · {item.error.code}</span>}
              </div>
              {'score' in item && <ScoringEvidence evidence={item.evidence} traceId={record.traceId} />}
            </li>)}
          </ul>}
        </section>
      </>}
    </div>
  </>;
}

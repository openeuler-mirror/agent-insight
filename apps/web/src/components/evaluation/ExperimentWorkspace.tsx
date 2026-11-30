'use client';

import { PendingExperimentCancellations } from './PendingExperimentCancellations';
import { BenchmarkResultView } from './BenchmarkResultView';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { Button } from '@/components/ui/button';
import { createEvaluationClient } from '@/lib/api/evaluation';
import type { Experiment, ExperimentJob, ExperimentReport, ExperimentResult } from '@/lib/api/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { ExperimentForm } from './ExperimentForm';
import { ExperimentManagement } from './ExperimentManagement';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationClient();
const stateLabel = (t: Translate): Record<Experiment['state'], string> => ({
  draft: t('evaluation.experimentWorkspace.draft'),
  queued: t('evaluation.experimentWorkspace.queued'),
  running: t('evaluation.experimentWorkspace.running'),
  completed: t('evaluation.experimentWorkspace.completed'),
  failed: t('evaluation.experimentWorkspace.failed'),
  cancelled: t('evaluation.experimentWorkspace.canceled'),
});
const modeLabel = (t: Translate) => ({
  score_only: t('evaluation.experimentWorkspace.scoreExistingTraces'), execute_then_score: t('evaluation.experimentWorkspace.runAndScore'),
  device_execute_then_score: t('evaluation.experimentWorkspace.runOnASelectedDeviceAnd'), benchmark: 'Benchmark',
});

function active(state: ExperimentJob['state']) {
  return state === 'queued' || state === 'running';
}

function ExperimentList({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [items, setItems] = useState<Experiment[]>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    api.listExperiments(projectId, request.signal).then(page => {
      if (!request.signal.aborted) setItems(page.items);
    }).catch(failure => { if (!request.signal.aborted) setError(errorMessage(failure)); });
    return () => request.abort();
  }, [projectId, refresh]);

  return (
    <>
      <PageHeader title={t('evaluation.experimentWorkspace.experiments')} actions={<Button asChild><Link href="/experiments/new">{t('evaluation.experimentWorkspace.createExperiment')}</Link></Button>} />
      <PendingExperimentCancellations projectId={projectId} />
      {error && <p role="alert" className="mb-3 break-words text-sm text-error">{error}</p>}
      {!error && !items && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentWorkspace.loadingExperiments')}</p>}
      {!error && items?.length === 0 && <p className="rounded-md border border-border p-5 text-sm text-foreground-muted">{t('evaluation.experimentWorkspace.noExperimentsYet')}</p>}
      {items && items.length > 0 && (
        <div className="overflow-auto rounded-md border border-border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-background-secondary text-foreground-muted">
              <tr><th className="p-3">{t('evaluation.experimentWorkspace.name')}</th><th className="p-3">{t('evaluation.experimentWorkspace.runMode')}</th><th className="p-3">{t('evaluation.experimentWorkspace.status')}</th></tr>
            </thead>
            <tbody>
              {items.map(item => (
                <tr key={item.id} className="border-t border-border">
                  <td className="p-3"><Link className="font-medium text-primary hover:underline"
                    href={`/experiments/${encodeURIComponent(item.id)}`}>{item.name}</Link></td>
                  <td className="p-3">{modeLabel(t)[item.plan.mode]}</td>
                  <td className="p-3">{stateLabel(t)[item.state]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Button className="mt-4 self-start" variant="outline" size="sm" onClick={() => setRefresh(previous => previous + 1)}>{t('evaluation.experimentWorkspace.refresh')}</Button>
    </>
  );
}

function ExperimentResults({ experimentId, items, caseLinks = true }: {
  experimentId: string; items: ExperimentResult[]; caseLinks?: boolean;
}) {
  const { t } = useI18n();
  if (!items.length) return <p className="text-sm text-foreground-muted">{t('evaluation.experimentWorkspace.noScoresYet')}</p>;
  return (
    <div className="overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-background-secondary text-foreground-muted">
          <tr><th className="p-3">{t('evaluation.experimentWorkspace.case')}</th><th className="p-3">{t('evaluation.experimentWorkspace.evaluators')}</th><th className="p-3">{t('evaluation.experimentWorkspace.result')}</th></tr>
        </thead>
        <tbody>
          {items.map(item => (
            <tr className="border-t border-border" key={JSON.stringify([item.caseId, item.evaluator.key, item.evaluator.version])}>
              <td className="p-3 font-mono text-xs">{caseLinks ? <Link className="text-primary hover:underline"
                href={`/experiments/${encodeURIComponent(experimentId)}/cases/${encodeURIComponent(item.caseId)}`}>
                {item.caseId}
              </Link> : item.caseId}</td>
              <td className="p-3">{item.evaluator.key} · {item.evaluator.version}</td>
              <td className="p-3">
                {item.status === 'scored'
                  ? <><span className="font-semibold">{item.score}</span> <span className="text-foreground-muted">（{item.minimum}–{item.maximum}）</span></>
                  : <span>{t('evaluation.experimentWorkspace.unscored', { reason: item.reason })}</span>}
                {item.traceId && <Link className="ml-2 text-primary hover:underline"
                  href={`/trace/${encodeURIComponent(item.traceId)}`}>{t('evaluation.experimentWorkspace.viewTrace')}</Link>}
                {item.evidence && (
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer text-foreground-muted">{t('evaluation.experimentWorkspace.scoringEvidence')}</summary>
                    <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(item.evidence, null, 2)}</pre>
                  </details>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExperimentDetail({ projectId, id }: { projectId: string; id: string }) {
  const { t } = useI18n();
  const [report, setReport] = useState<ExperimentReport>();
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const startKey = useRef<string>(undefined);
  const pending = useRef<AbortController>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    async function load() {
      try {
        const data = await api.getExperimentReport(projectId, id, request.signal);
        if (request.signal.aborted) return;
        setReadError('');
        setReport(data);
        polling = !!data.job && active(data.job.state);
        if (polling) timer = setTimeout(() => void load(), 1000);
      } catch (failure) {
        if (request.signal.aborted) return;
        setReadError(errorMessage(failure));
        if (polling && (!(failure instanceof ApiRequestError) || failure.details.retryable)) {
          timer = setTimeout(() => void load(), 3000);
        }
      }
    }
    void load();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [projectId, id, refresh]);

  async function submit(action: 'start' | 'cancel') {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setActionError('');
    setSubmitting(true);
    try {
      if (action === 'start') {
        startKey.current ??= crypto.randomUUID();
        await api.startExperiment(projectId, id, startKey.current, request.signal);
      } else {
        const result = await api.cancelExperiment(projectId, id, request.signal);
        if (!request.signal.aborted) setReport(result);
      }
    } catch (failure) {
      if (!request.signal.aborted) setActionError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!request.signal.aborted) {
        setRefresh(previous => previous + 1);
        setSubmitting(false);
      }
    }
  }

  const back = <Link href="/experiments" className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.experimentWorkspace.backToExperiments')}</Link>;
  const refreshButton = <Button variant="outline" size="sm" onClick={() => setRefresh(previous => previous + 1)}>{t('evaluation.experimentWorkspace.refresh')}</Button>;
  if (!report) return <>
    {back}
    {readError ? <><p role="alert" className="mb-3 break-words text-sm text-error">{readError}</p>{refreshButton}</>
      : <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentWorkspace.loadingExperiments')}</p>}
  </>;
  const { experiment, job, results } = report;
  return (
    <>
      {back}
      <PageHeader title={experiment.name} description={modeLabel(t)[experiment.plan.mode]} actions={<>
        {refreshButton}
        {experiment.state === 'draft' && <Button disabled={submitting} onClick={() => void submit('start')}>{t('evaluation.experimentWorkspace.startExperiment')}</Button>}
        {job && active(job.state) && <Button variant="outline" disabled={submitting} onClick={() => void submit('cancel')}>{t('evaluation.experimentWorkspace.cancelRun')}</Button>}
      </>} />
      <div className="mb-5 space-y-2 rounded-md border border-border p-4 text-sm">
        <p role="status">{stateLabel(t)[job?.state ?? experiment.state]}
          {job && <span className="text-foreground-muted"> {t('evaluation.experimentWorkspace.ofCasesProcessed', { completedCases: job.completedCases, totalCases: job.totalCases })}</span>}</p>
        <p className="text-foreground-muted">{t('evaluation.experimentWorkspace.datasets')} <Link className="text-primary hover:underline"
          href={`/dataset/${encodeURIComponent(experiment.plan.dataset.id)}?revision=${encodeURIComponent(experiment.plan.dataset.revision)}`}>
          v{experiment.plan.dataset.revision}</Link></p>
        {(experiment.plan.mode === 'execute_then_score' || experiment.plan.mode === 'device_execute_then_score') &&
          <p className="text-foreground-muted">{t('evaluation.experimentWorkspace.executionTarget', { executionTarget: experiment.plan.executionTarget })}</p>}
        {job && <p className="break-words text-foreground-muted">{t('evaluation.experimentWorkspace.runId')} <span className="font-mono text-xs">{job.id}</span></p>}
        {job?.errorId && <p role="alert" className="break-words text-error">{t('evaluation.experimentWorkspace.experimentFailedErrorId', { value1: job.errorCode ?? 'EXPERIMENT_FAILED', errorId: job.errorId })}</p>}
      </div>
      {readError && <p role="alert" className="mb-3 break-words text-sm text-error">{readError}</p>}
      {actionError && <p role="alert" className="mb-3 break-words text-sm text-error">{actionError}</p>}
      <h2 className="mb-2 text-base font-semibold">{t('evaluation.experimentWorkspace.scores')}</h2>
      {experiment.plan.mode === 'benchmark'
        ? <>
          <BenchmarkResultView key={experiment.id} projectId={projectId} experimentId={experiment.id} revision={refresh} />
          {experiment.plan.additionalEvaluators?.length && results.length > 0 ? <div className="my-3 space-y-2">
            <h3 className="text-sm font-medium">{t('evaluation.experimentWorkspace.additionalEvaluatorResults')}</h3>
            <ExperimentResults experimentId={experiment.id} items={results.filter(item =>
              experiment.plan.mode === 'benchmark' && experiment.plan.additionalEvaluators?.some(reference =>
                reference.key === item.evaluator.key && reference.version === item.evaluator.version))} caseLinks={false} />
          </div> : undefined}
        </>
        : <ExperimentResults experimentId={experiment.id} items={results} />}
      <ExperimentManagement projectId={projectId} id={id} experiment={experiment} onChanged={() => setRefresh(value => value + 1)} />
    </>
  );
}

export function ExperimentWorkspace(props: { projectId: string } & ({ mode: 'list' } | { mode: 'new'; initialDataset?: { id: string; revision?: string } } | { mode: 'detail'; id: string })) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/experiments" projectId={props.projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          {props.mode === 'list' && <ExperimentList projectId={props.projectId} />}
          {props.mode === 'new' && <><PageHeader title={t('evaluation.experimentWorkspace.createExperiment')} /><ExperimentForm projectId={props.projectId} initialDataset={props.initialDataset} /></>}
          {props.mode === 'detail' && <ExperimentDetail key={props.id} projectId={props.projectId} id={props.id} />}
        </PageContainer>
      </main>
    </div>
  );
}

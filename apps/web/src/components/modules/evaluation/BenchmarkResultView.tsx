'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { BenchmarkCaseDiagnosis } from '@/components/modules/diagnosis/BenchmarkCaseDiagnosis';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { benchmarkCaseStates, createBenchmarkClient } from '@/lib/api/modules/evaluation/benchmark';
import type { BenchmarkArtifact, BenchmarkCaseResult, BenchmarkCaseState, BenchmarkPlan, BenchmarkReport, BenchmarkVerdict } from '@/lib/api/modules/evaluation/benchmark';
import type { ExperimentResult } from '@/lib/api/modules/evaluation/evaluation';
import { metricId } from '@/lib/modules/evaluation/experiment-score';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { downloadBlob } from '@/lib/shared/client/download-blob';
import { benchmarkArtifactPreview, benchmarkHtmlPreview, benchmarkPreviewLimit } from '@/lib/modules/evaluation/benchmark-artifact-preview';
import { useI18n } from '@/i18n/provider';
import { evaluationFailureMessage, evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import type { Translate } from '@/i18n/messages';
import { casePageParams, experimentCasePage, type ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';
import { EvaluatorScoreCells, EvaluatorScoreHeaders, useEvaluatorScores } from './ExperimentEvaluatorScores';
import { action, box, CaseDetailsLink, cell, ExperimentOverallScore, ExperimentReportPagination, head, pinned, replaceCasePageUrl } from './ExperimentReportPresentation';
import { ScoringEvidence } from './ScoringEvidence';

const api = createBenchmarkClient();
export const verdictNames = (t: Translate) => ({ pass: t('evaluation.benchmarkResultView.passed'), warn: t('evaluation.benchmarkResultView.warning'), fail: t('evaluation.benchmarkResultView.failed'), unknown: t('evaluation.benchmarkResultView.unknown') });
export const stateNames = (t: Translate): Record<BenchmarkCaseState, string> => ({
  pending: t('evaluation.benchmarkResultView.queuedForDispatch'), dispatching: t('evaluation.benchmarkResultView.dispatching'), dispatch_unknown: t('evaluation.benchmarkResultView.awaitingDispatchConfirmation'), running_agent: t('evaluation.benchmarkResultView.agentRunning'),
  collecting: t('evaluation.benchmarkResultView.collecting'), uploading: t('evaluation.benchmarkResultView.uploading'), cleaning: t('evaluation.benchmarkResultView.cleaningUp'), submitted: t('evaluation.benchmarkResultView.submitted'),
  evaluated: t('evaluation.benchmarkResultView.scored'), evaluation_failed: t('evaluation.benchmarkResultView.evaluationFailed'), submission_invalid: t('evaluation.benchmarkResultView.invalidSubmission'),
  execution_failed: t('evaluation.benchmarkResultView.failed2'), dispatch_failed: t('evaluation.benchmarkResultView.dispatchFailed'), blocked: t('evaluation.benchmarkResultView.blocked'), cancelled: t('evaluation.benchmarkResultView.canceled'),
});

function artifactDigest(value: string) {
  return value.startsWith('sha256:') ? value : `sha256:${value}`;
}

export function BenchmarkArtifactItem({ projectId, artifact, evaluationId, downloadOnly }: {
  projectId: string; artifact: BenchmarkArtifact; evaluationId?: string; downloadOnly?: string;
}) {
  const { t, localeTag } = useI18n();
  const [preview, setPreview] = useState<{ text: string } | ReturnType<typeof benchmarkHtmlPreview>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const previewKind = benchmarkArtifactPreview(artifact.mediaType, artifact.sizeBytes);

  async function open(asPreview: boolean) {
    if (pending.current) return;
    const active = new AbortController();
    pending.current = active;
    setBusy(true);
    setError('');
    try {
      const response = await api.artifact(projectId, artifact.artifactId, evaluationId, active.signal);
      const data = await response.blob();
      if (active.signal.aborted) return;
      if (asPreview) {
        if (data.size > benchmarkPreviewLimit) throw new Error(t('evaluation.benchmarkResultView.thisFileExceedsThePreviewSize') + ' · WEB_BENCHMARK_PREVIEW_LIMIT');
        const text = await data.text();
        if (!active.signal.aborted) setPreview(previewKind === 'html' ? benchmarkHtmlPreview(text) : { text });
      } else downloadBlob(data, artifact.name);
    } catch (failure) {
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  if (downloadOnly) return <li>
    <Button type="button" size="sm" variant="outline"
      className="h-auto border-border bg-card px-2.5 py-1 text-xs font-normal text-foreground-secondary shadow-none hover:bg-background-secondary"
      disabled={busy} onClick={() => void open(false)}>
      {busy ? t('evaluation.harborReport.downloadingEvidence') : downloadOnly}
    </Button>
    {error && <p role="alert" className="mt-2 break-words text-xs text-error">{error}</p>}
  </li>;

  return <li className="space-y-2 py-2">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="break-all font-medium">{evaluationPublicText(artifact.name)}</span>
      {artifact.kind && <span>{artifact.kind}</span>}
      {artifact.evidenceSource && <span>{artifact.evidenceSource}</span>}
      <span className="text-foreground-muted">{artifact.sizeBytes.toLocaleString(localeTag)} B</span>
      {previewKind && <Button type="button" size="sm" variant="outline" disabled={busy}
        onClick={() => preview === undefined ? void open(true) : setPreview(undefined)}>
        {preview === undefined ? t('evaluation.benchmarkResultView.preview') : t('evaluation.benchmarkResultView.closePreview')}
      </Button>}
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void open(false)}>{t('evaluation.benchmarkResultView.download')}</Button>
    </div>
    {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
    {preview && ('text' in preview
      ? <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background-secondary p-3 text-xs">{preview.text}</pre>
      : <div className="space-y-2">
          <p className="text-xs text-foreground-muted">{t('evaluation.benchmarkResultView.isolatedHtmlPreview')}</p>
          <iframe {...preview} title={evaluationPublicText(artifact.name)} className="h-96 w-full rounded-md border border-border bg-background" />
        </div>)}
  </li>;
}

export function BenchmarkCaseDetails({ projectId, experimentId, item, evaluatorKey, casePath }: {
  projectId: string; experimentId: string; item: BenchmarkCaseResult; evaluatorKey: string; casePath: string;
}) {
  const { t, localeTag } = useI18n();
  const tone = item.outcome === 'pass' ? 'bg-success-subtle text-success' :
    item.outcome === 'fail' ? 'bg-error-subtle text-error' : item.outcome === 'warn' ?
      'bg-warning-subtle text-warning' : 'bg-background-secondary text-foreground-muted';
  const status = stateNames(t)[item.runStatus];
  const title = 'mb-2 text-xs font-semibold text-foreground-secondary';
  return <div className="space-y-3.5 text-sm [overflow-wrap:anywhere]">
    <section className={box + ' overflow-hidden'}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3">
        <h2 className="font-semibold">{t('evaluation.benchmarkResultView.scoringDetails')}</h2>
        <span className="text-xs text-foreground-secondary">{evaluationPublicText(evaluatorKey)}</span>
        <span className="ml-auto text-xs text-foreground-secondary">{t('evaluation.benchmarkResultView.runStatus')} · {status}</span>
        {item.outcome && <span className={'rounded-full px-2 py-0.5 text-xs font-medium ' + tone}>{verdictNames(t)[item.outcome]}</span>}
        <span className="flex items-baseline gap-2 text-xs text-foreground-secondary">
          {t('evaluation.experimentAnalytics.overallScore')}
          <strong className="text-xl tabular-nums text-foreground">{item.score?.toLocaleString(localeTag, { maximumFractionDigits: 2 }) ?? '—'}</strong>
        </span>
      </div>
      <div className="space-y-2 px-4 py-3 empty:hidden">
        {item.failure && <p className="text-error">{evaluationFailureMessage(item.failure.code,
          item.failure.message || t('evaluation.benchmarkResultView.runFailed'), t)} · {evaluationPublicText(item.failure.code)}</p>}
        {item.summary && <p className="whitespace-pre-wrap">{evaluationPublicText(item.summary)}</p>}
        {item.primaryMetric && <p className="text-xs text-foreground-secondary">
          {item.primaryMetric.key} · <strong className="text-foreground">{String(item.primaryMetric.value ?? '—')}</strong>
        </p>}
        {item.nativeMetrics != null && <details className="text-xs">
          <summary className="cursor-pointer text-foreground-muted">{t('evaluation.benchmarkResultView.rawMetrics')}</summary>
          <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap rounded-md bg-background-secondary p-2">{JSON.stringify(item.nativeMetrics, null, 2)}</pre>
        </details>}
      </div>
    </section>
    <div className="grid gap-3.5 lg:grid-cols-2">
      <section className={box + ' min-w-0 px-4 py-3'}>
        <h2 className={title}>{t('evaluation.versionAnalysis.taskInput')}</h2>
        <p className="max-h-64 overflow-auto whitespace-pre-wrap">{item.instruction ? evaluationPublicText(item.instruction) : '—'}</p>
      </section>
      <section className={box + ' min-w-0 px-4 py-3'}>
        <h2 className={title}>{t('evaluation.benchmarkResultView.runSubmissions')}</h2>
        {item.submissions.length > 0 ? <ul className="divide-y divide-border">
          {item.submissions.map(artifact => <BenchmarkArtifactItem key={artifact.artifactId} projectId={projectId} artifact={artifact} />)}
        </ul> : <p className="text-xs text-foreground-muted">{t('evaluation.benchmarkResultView.noSubmissions')}</p>}
      </section>
    </div>
    {item.evaluation && item.evidenceArtifacts.length > 0 && <section className={box + ' px-4 py-3'}>
      <h2 className={title}>{t('evaluation.benchmarkResultView.evaluationEvidence')}</h2>
      <ul className="divide-y divide-border">
        {item.evidenceArtifacts.map(artifact => <BenchmarkArtifactItem key={artifact.artifactId} projectId={projectId}
          artifact={artifact} evaluationId={item.evaluation?.evaluationId} />)}
      </ul>
    </section>}
    <BenchmarkCaseDiagnosis projectId={projectId} experimentId={experimentId} evaluatorKey={evaluatorKey} item={item} casePath={casePath} />
    <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-foreground-muted">
      <p>{t('evaluation.benchmarkResultView.run', { runId: item.execution.runId,
        value2: item.execution.submissionSource ? ' · ' + item.execution.submissionSource : '' })}</p>
      {item.evaluation && <p>{t('evaluation.benchmarkResultView.evaluation', { evaluationId: item.evaluation.evaluationId, status: item.evaluation.status })}</p>}
    </div>
  </div>;
}

const additionalEvaluationReasons: Readonly<Record<string, string>> = {
  BENCHMARK_ADDITIONAL_TRACE_MISSING: 'evaluation.experimentWorkspace.harborTraceMissing',
  BENCHMARK_ADDITIONAL_TRACE_NOT_READY: 'evaluation.experimentWorkspace.harborTraceNotReady',
  BENCHMARK_ADDITIONAL_EVALUATOR_UNAVAILABLE: 'evaluation.experimentWorkspace.harborEvaluatorUnavailable',
  BENCHMARK_ADDITIONAL_EVALUATION_FAILED: 'evaluation.experimentWorkspace.harborEvaluationFailed',
  BENCHMARK_ADDITIONAL_CASE_FAILED: 'evaluation.experimentWorkspace.harborCaseFailed',
};

function AdditionalEvidence({ scores, caseId }: {
  scores: ReturnType<typeof useEvaluatorScores>; caseId: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rows = scores.byCase.get(caseId)?.filter(row => metricId(row.evaluator) !== scores.columns[0]?.id &&
    (row.evidence || row.traceId || row.status === 'unscored'));
  if (!rows?.length) return null;
  return <details className="mt-1 text-xs font-normal" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-primary">{t('evaluation.experimentWorkspace.scoringEvidence')}</summary>
    {open && rows.map(row => {
      const id = metricId(row.evaluator);
      const column = scores.columns.find(item => item.id === id);
      return <div key={id}
        className="mt-2 space-y-1 border-t border-border pt-2 wrap-anywhere">
        <p className="font-medium" title={column?.title}>{column?.name ?? row.evaluator.key}</p>
        {row.status === 'unscored' && <p>{t('evaluation.experimentWorkspace.unscored', {
          reason: Object.hasOwn(additionalEvaluationReasons, row.reason) ? t(additionalEvaluationReasons[row.reason]) : row.reason,
        })}</p>}
        {row.traceId && <Link className="text-primary hover:underline" href={'/trace/' + encodeURIComponent(row.traceId)}>
          {t('evaluation.experimentWorkspace.viewTrace')}
        </Link>}
        {row.evidence && <ScoringEvidence evaluatorId={row.evaluator.key} evidence={row.evidence} traceId={row.traceId} collapsiblePoints />}
      </div>;
    })}
  </details>;
}

export function BenchmarkResultView({ projectId, experimentId, revision, plan, results, summary }: {
  projectId: string; experimentId: string; revision: number; plan: BenchmarkPlan;
  results: readonly ExperimentResult[]; summary: (datasetName?: string) => ReactNode;
}) {
  const { t } = useI18n();
  const scores = useEvaluatorScores(plan, results);
  const [report, setReport] = useState<BenchmarkReport>();
  // Back navigation can restore a cached server page with older filters than the current URL.
  const search = useSearchParams();
  const { page = 1, limit: pageSize = 20, caseStatus: status, caseVerdict: verdict, focus } = experimentCasePage(Object.fromEntries(search));
  const casePage = casePageParams({ page, limit: pageSize, caseStatus: status, caseVerdict: verdict, cursors: [] }).toString();
  const focusedRow = useRef<HTMLTableRowElement>(null);
  const [highlighted, setHighlighted] = useState(focus);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  function show(changes: Partial<ExperimentCasePage>) {
    const next = { page: 1, limit: pageSize, caseStatus: status, caseVerdict: verdict, cursors: [], ...changes };
    setHighlighted(undefined);
    replaceCasePageUrl(next);
  }

  const focusVisible = !loading && !error && focus && report?.cases.some(item => item.caseId === focus);
  useEffect(() => {
    if (!focusVisible) return;
    focusedRow.current?.scrollIntoView({ block: 'nearest' });
    const timer = setTimeout(() => setHighlighted(undefined), 2500);
    return () => clearTimeout(timer);
  }, [focusVisible]);

  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    setError('');
    async function load() {
      try {
        const data = await api.report(projectId, experimentId, { page, pageSize, status, verdict }, active.signal);
        if (active.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(data.pagination.total / data.pagination.pageSize));
        if (page > lastPage) {
          replaceCasePageUrl({ page: lastPage, limit: pageSize, caseStatus: status, caseVerdict: verdict, cursors: [] });
          return;
        }
        setReport(data);
        setError('');
        if (data.traceLinksPending || ['running', 'preparing', 'queued'].includes(data.status)) timer = setTimeout(() => void load(), 2000);
      } catch (failure) {
        if (!active.signal.aborted) setError(errorMessage(failure));
      } finally {
        if (!active.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => { active.abort(); clearTimeout(timer); };
  }, [projectId, experimentId, page, pageSize, status, verdict, revision]);

  const showNativeMetric = report?.cases.some(item => item.primaryMetric &&
    (item.primaryMetric.key !== 'benchmark.score' || item.primaryMetric.value !== item.score));
  const experimentScore = report?.status === 'completed' ? report.metrics.averageScore.value ?? undefined : undefined;
  return <div className="space-y-3.5">
    {summary(report?.benchmark.displayName)}
    <ExperimentOverallScore total={report?.progress.total} score={experimentScore} columns={scores.columns} official />
    <section className={box + ' overflow-hidden'} aria-label={t('evaluation.benchmarkResultView.benchmarkResults')}>
    <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold">{t('evaluation.experimentAnalytics.caseDetails')}</h2>
    {report && <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 text-xs text-foreground-muted">
      <p>{t('evaluation.benchmarkResultView.coverage', { completed: report.progress.completed, total: report.progress.total, coverageRate: report.progress.coverageRate })}</p>
      {report.traceLinksPending && <p role="status">{t('evaluation.benchmarkResultView.linkingTraces')}</p>}
      {report.metrics.primary && report.metrics.primary.key !== 'benchmark.score' && <p>{report.metrics.primary.key} {report.metrics.primary.value ?? '—'}
        {report.metrics.primary.numerator === undefined ? '' : ' · ' + report.metrics.primary.numerator + '/' + report.metrics.primary.denominator}</p>}
      <p>{Object.entries(report.outcomes).map(([key, value]) => verdictNames(t)[key as BenchmarkVerdict] + ' ' + value).join(' · ')}</p>
    </div>}
    <div className="flex flex-wrap gap-2 px-4 py-3">
      <label className="space-y-1 text-sm">{t('evaluation.benchmarkResultView.runStatus')}
        <ChoiceSelect label={t('evaluation.benchmarkResultView.runStatus')} className="flex w-48" value={status ?? ''}
          onValueChange={nextValue => show({ caseStatus: (nextValue || undefined) as BenchmarkCaseState | undefined })}>
          <option value="">{t('common.all')}</option>{benchmarkCaseStates.map(value => <option key={value} value={value}>{stateNames(t)[value]}</option>)}
        </ChoiceSelect>
      </label>
      <label className="space-y-1 text-sm">{t('evaluation.benchmarkResultView.verdict')}
        <ChoiceSelect label={t('evaluation.benchmarkResultView.verdict')} className="flex w-36" value={verdict ?? ''}
          onValueChange={nextValue => show({ caseVerdict: (nextValue || undefined) as BenchmarkVerdict | undefined })}>
          <option value="">{t('common.all')}</option>{Object.entries(verdictNames(t)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </ChoiceSelect>
      </label>
    </div>
    {error && <p role="alert" className="break-words p-4 text-sm text-error">{error}</p>}
    {loading && <p role="status" className="p-4 text-sm text-foreground-muted">{t('evaluation.benchmarkResultView.loadingBenchmarkResults')}</p>}
    {!loading && !error && report && (
      report.cases.length ? <div className="overflow-x-auto">
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1100 }}>
          <thead>
            <tr>
              <th scope="col" className="md:left-0" style={{ ...head, minWidth: 150, zIndex: 2 }}>{t('evaluation.experimentWorkspace.case')}</th>
              <th scope="col" style={head}>{t('evaluation.benchmarkResultView.runStatus')}</th>
              <th scope="col" style={head}>{t('evaluation.benchmarkResultView.runSubmissions')}</th>
              {showNativeMetric && <th scope="col" style={head}>{t('evaluation.benchmarkResultView.benchmarkMetrics')}</th>}
              <EvaluatorScoreHeaders columns={scores.columns} />
              <th scope="col" style={head}>{t('evaluation.benchmarkResultView.verdict')}</th>
              <th scope="col" style={{ ...head, ...pinned, zIndex: 2, textAlign: 'center' }}>{t('evaluation.experimentAnalytics.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {report.cases.map(item => (
              <tr key={item.caseId} ref={focus === item.caseId ? focusedRow : undefined}
                className={highlighted === item.caseId ? 'bg-primary/5' : undefined}>
                <td style={{ ...cell, maxWidth: 250 }} className="wrap-anywhere font-medium md:sticky md:left-0 md:bg-card">
                  {item.externalCaseId ?? item.caseId}
                  {item.instruction && <p className="mt-1 line-clamp-2 text-xs font-normal text-foreground-secondary">
                    {evaluationPublicText(item.instruction)}
                  </p>}
                  {scores.columns.length > 1 && <AdditionalEvidence scores={scores} caseId={item.caseId} />}
                </td>
                <td style={cell}>{stateNames(t)[item.runStatus] ?? item.runStatus}</td>
                <td style={{ ...cell, maxWidth: 280 }} className="text-foreground-secondary">
                  {item.submissions.length ? <>
                    <p className="truncate" title={item.submissions.map(artifact => evaluationPublicText(artifact.name)).join('\n')}>
                      {item.submissions.length} · {item.submissions.map(artifact => evaluationPublicText(artifact.name)).join(t('evaluation.shared.listSeparator'))}
                    </p>
                    <p className="mt-1 truncate text-xs text-foreground-muted"
                      title={item.submissions.map(artifact => evaluationPublicText(artifact.name) + ' ' + artifactDigest(artifact.sha256)).join('\n')}>
                      {item.submissions.map(artifact => artifactDigest(artifact.sha256)).join(' · ')}
                    </p>
                  </> : '—'}
                </td>
                {showNativeMetric && <td style={cell}>{item.primaryMetric ? item.primaryMetric.key + ' · ' + String(item.primaryMetric.value ?? '—') : '—'}</td>}
                <EvaluatorScoreCells columns={scores.columns} results={scores.byCase.get(item.caseId)} fallback={item.score ?? undefined} />
                <td style={cell}>{item.outcome ? verdictNames(t)[item.outcome] : t('evaluation.benchmarkResultView.awaitingScoring')}</td>
                <td style={{ ...cell, ...pinned, textAlign: 'center' }}>
                  <CaseDetailsLink id={experimentId} caseId={item.caseId} casePage={casePage}
                    style={{ ...action, color: 'var(--primary)', borderColor: 'var(--primary)' }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div> : <p className="p-4 text-sm text-foreground-muted">{t('evaluation.benchmarkResultView.noResultsMatchTheSelectedFilters')}</p>
    )}
    {report && !loading && !error && <ExperimentReportPagination page={report.pagination.page} limit={pageSize}
      total={report.pagination.total} lastPage={Math.max(1, Math.ceil(report.pagination.total / report.pagination.pageSize))}
      hasNextPage={report.pagination.page * report.pagination.pageSize < report.pagination.total}
      onPage={next => show({ page: next })} onLimit={size => show({ limit: size })} />}
    </section>
  </div>;
}

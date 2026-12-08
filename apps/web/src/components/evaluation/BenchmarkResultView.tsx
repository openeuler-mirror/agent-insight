'use client';

import Link from 'next/link';
import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button } from '@/components/ui/button';
import { benchmarkCaseStates, createBenchmarkClient } from '@/lib/api/benchmark';
import type { BenchmarkArtifact, BenchmarkCaseState, BenchmarkReport, BenchmarkVerdict } from '@/lib/api/benchmark';
import { errorMessage } from '@/lib/errors/api-request';
import { downloadBlob } from '@/lib/client/download-blob';
import { benchmarkArtifactPreview, benchmarkHtmlPreview, benchmarkPreviewLimit } from '@/lib/client/benchmark-artifact-preview';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createBenchmarkClient();
const pageSize = 20;
export const verdictNames = (t: Translate) => ({ pass: t('evaluation.benchmarkResultView.passed'), warn: t('evaluation.benchmarkResultView.warning'), fail: t('evaluation.benchmarkResultView.failed'), unknown: t('evaluation.benchmarkResultView.unknown') });
export const stateNames = (t: Translate): Record<BenchmarkCaseState, string> => ({
  pending: t('evaluation.benchmarkResultView.queuedForDispatch'), dispatching: t('evaluation.benchmarkResultView.dispatching'), dispatch_unknown: t('evaluation.benchmarkResultView.awaitingDispatchConfirmation'), running_agent: t('evaluation.benchmarkResultView.agentRunning'),
  collecting: t('evaluation.benchmarkResultView.collecting'), uploading: t('evaluation.benchmarkResultView.uploading'), cleaning: t('evaluation.benchmarkResultView.cleaningUp'), submitted: t('evaluation.benchmarkResultView.submitted'),
  evaluated: t('evaluation.benchmarkResultView.scored'), evaluation_failed: t('evaluation.benchmarkResultView.evaluationFailed'), submission_invalid: t('evaluation.benchmarkResultView.invalidSubmission'),
  execution_failed: t('evaluation.benchmarkResultView.failed2'), dispatch_failed: t('evaluation.benchmarkResultView.dispatchFailed'), blocked: t('evaluation.benchmarkResultView.blocked'), cancelled: t('evaluation.benchmarkResultView.canceled'),
});
const heading: CSSProperties = {
  textAlign: 'left', padding: '8px 12px', fontSize: 11, fontWeight: 600,
  color: 'var(--foreground-muted)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
  background: 'var(--card-bg)', position: 'sticky', top: 0, zIndex: 1,
};
const cell: CSSProperties = {
  padding: '9px 12px', fontSize: 12, color: 'var(--foreground)',
  borderBottom: '1px solid var(--border)', verticalAlign: 'top',
};
const pinned = {
  width: 128, whiteSpace: 'nowrap', position: 'sticky', right: 0,
  background: 'var(--card-bg)', boxShadow: '-6px 0 8px -6px rgba(0,0,0,.18)',
} as const;
const select = 'block rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';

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
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void open(false)}>
      {busy ? t('evaluation.harborReport.downloadingEvidence') : downloadOnly}
    </Button>
    {error && <p role="alert" className="mt-2 break-words text-xs text-error">{error}</p>}
  </li>;

  return <li className="space-y-2 py-2">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="break-all font-medium">{artifact.name}</span>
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
          <iframe {...preview} title={artifact.name} className="h-96 w-full rounded-md border border-border bg-background" />
        </div>)}
  </li>;
}

export function BenchmarkResultView({ projectId, experimentId, revision }: {
  projectId: string; experimentId: string; revision: number;
}) {
  const { t } = useI18n();
  const [report, setReport] = useState<BenchmarkReport>();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<BenchmarkCaseState>();
  const [verdict, setVerdict] = useState<BenchmarkVerdict>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string>();
  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    setError('');
    async function load() {
      try {
        const data = await api.report(projectId, experimentId, { page, pageSize, status, verdict }, active.signal);
        if (active.signal.aborted) return;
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
  }, [projectId, experimentId, page, status, verdict, revision]);

  return <section className="space-y-4" aria-label={t('evaluation.benchmarkResultView.benchmarkResults')}>
    {report && <div className="grid gap-3 rounded-md border border-border p-4 text-sm sm:grid-cols-3">
      <p>{report.benchmark.displayName} · {report.benchmark.evaluatorKey}</p>
      <p>{t('evaluation.benchmarkResultView.coverage', { completed: report.progress.completed, total: report.progress.total, coverageRate: report.progress.coverageRate })}</p>
      {report.traceLinksPending && <p role="status">{t('evaluation.benchmarkResultView.linkingTraces')}</p>}
      <p>{t('evaluation.benchmarkResultView.averageScoreItems', { value1: report.metrics.averageScore.value ?? '—', count: report.metrics.averageScore.count })}</p>
      {report.metrics.primary && <p>{report.metrics.primary.key} {report.metrics.primary.value ?? '—'}
        {report.metrics.primary.numerator === undefined ? '' : ' · ' + report.metrics.primary.numerator + '/' + report.metrics.primary.denominator}</p>}
      <p className="sm:col-span-2">{Object.entries(report.outcomes).map(([key, value]) => verdictNames(t)[key as BenchmarkVerdict] + ' ' + value).join(' · ')}</p>
    </div>}
    <div className="flex flex-wrap gap-2">
      <label className="space-y-1 text-sm">{t('evaluation.benchmarkResultView.runStatus')}<select className={select} value={status ?? ''} onChange={event => {
        setStatus((event.target.value || undefined) as BenchmarkCaseState | undefined); setPage(1); setExpanded(undefined);
      }}>
        <option value="">{t('common.all')}</option>{benchmarkCaseStates.map(value => <option key={value} value={value}>{stateNames(t)[value]}</option>)}
      </select></label>
      <label className="space-y-1 text-sm">{t('evaluation.benchmarkResultView.verdict')}<select className={select} value={verdict ?? ''} onChange={event => {
        setVerdict((event.target.value || undefined) as BenchmarkVerdict | undefined); setPage(1); setExpanded(undefined);
      }}>
        <option value="">{t('common.all')}</option>{Object.entries(verdictNames(t)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    </div>
    {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
    {loading && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.benchmarkResultView.loadingBenchmarkResults')}</p>}
    {!loading && !error && report && (
      report.cases.length ? <div className="overflow-x-auto rounded-[10px] border border-border bg-card">
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1100 }}>
          <thead>
            <tr>
              <th scope="col" style={heading}>{t('evaluation.experimentWorkspace.case')}</th>
              <th scope="col" style={heading}>{t('evaluation.benchmarkResultView.runStatus')}</th>
              <th scope="col" style={heading}>{t('evaluation.benchmarkResultView.runSubmissions')}</th>
              <th scope="col" style={heading}>{t('evaluation.benchmarkResultView.benchmarkMetrics')}</th>
              <th scope="col" style={heading}>{t('evaluation.experimentAnalytics.overallScore')}</th>
              <th scope="col" style={heading}>{t('evaluation.benchmarkResultView.verdict')}</th>
              <th scope="col" style={{ ...heading, ...pinned, zIndex: 2, textAlign: 'center' }}>{t('evaluation.experimentAnalytics.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {report.cases.map(item => {
              const open = expanded === item.caseId;
              const evidenceId = 'benchmark-case-' + item.caseId;
              return <Fragment key={item.caseId}>
                <tr>
                  <td style={{ ...cell, maxWidth: 200 }} className="break-words font-medium">{item.externalCaseId ?? item.caseId}</td>
                  <td style={cell}>{stateNames(t)[item.runStatus] ?? item.runStatus}</td>
                  <td style={{ ...cell, maxWidth: 280 }} className="text-foreground-secondary">
                    {item.submissions.length ? <>
                      <p className="truncate" title={item.submissions.map(artifact => artifact.name).join('\n')}>
                        {item.submissions.length} · {item.submissions.map(artifact => artifact.name).join(t('evaluation.shared.listSeparator'))}
                      </p>
                      <p className="mt-1 truncate text-xs text-foreground-muted" title={item.submissions.map(artifact => `${artifact.name} ${artifactDigest(artifact.sha256)}`).join('\n')}>
                        {item.submissions.map(artifact => artifactDigest(artifact.sha256)).join(' · ')}
                      </p>
                    </> : '—'}
                  </td>
                  <td style={cell}>{item.primaryMetric ? item.primaryMetric.key + ' · ' + String(item.primaryMetric.value ?? '—') : '—'}</td>
                  <td style={{ ...cell, fontWeight: 700 }}>{item.score ?? '—'}</td>
                  <td style={cell}>{item.outcome ? verdictNames(t)[item.outcome] : t('evaluation.benchmarkResultView.awaitingScoring')}</td>
                  <td style={{ ...cell, ...pinned, textAlign: 'center' }}>
                    <button type="button" aria-expanded={open} aria-controls={evidenceId}
                      className="inline-flex cursor-pointer items-center whitespace-nowrap rounded-md border border-primary bg-card px-2.5 py-[3px] text-[11.5px] text-primary"
                      onClick={() => setExpanded(open ? undefined : item.caseId)}>
                      {t(open ? 'common.close' : 'evaluation.experimentAnalytics.details')}
                    </button>
                  </td>
                </tr>
                {open && <tr id={evidenceId}><td colSpan={7} className="border-b border-border p-3.5">
                  <div className="space-y-2 text-sm">
              {item.summary && <p className="break-words">{item.summary}</p>}
              {item.failure && <p className="break-words text-error">{item.failure.message || t('evaluation.benchmarkResultView.runFailed')} · {item.failure.code}</p>}
              <p>{t('evaluation.benchmarkResultView.run', { runId: item.execution.runId, value2: item.execution.submissionSource ? ' · ' + item.execution.submissionSource : '' })}</p>
              {item.execution.traceId && <Link href={'/trace/' + encodeURIComponent(item.execution.traceId)}
                className="text-primary hover:underline">{t('evaluation.benchmarkResultView.viewTrace')}</Link>}
              {item.evaluation && <p>{t('evaluation.benchmarkResultView.evaluation', { evaluationId: item.evaluation.evaluationId, status: item.evaluation.status })}</p>}
              {item.primaryMetric && <p>{item.primaryMetric.key} · {String(item.primaryMetric.value ?? '—')}</p>}
              {item.nativeMetrics !== null && <details><summary className="cursor-pointer">{t('evaluation.benchmarkResultView.benchmarkMetrics')}</summary>
                <pre className="max-h-52 overflow-auto whitespace-pre-wrap bg-background-secondary p-2 text-xs">{JSON.stringify(item.nativeMetrics, null, 2)}</pre>
              </details>}
              {item.submissions.length > 0 && <section><h3 className="font-medium">{t('evaluation.benchmarkResultView.runSubmissions')}</h3><ul className="divide-y divide-border">
                {item.submissions.map(artifact => <BenchmarkArtifactItem key={artifact.artifactId} projectId={projectId} artifact={artifact} />)}
              </ul></section>}
              {item.evaluation && item.evidenceArtifacts.length > 0 && <section><h3 className="font-medium">{t('evaluation.benchmarkResultView.evaluationEvidence')}</h3><ul className="divide-y divide-border">
                {item.evidenceArtifacts.map(artifact => <BenchmarkArtifactItem key={artifact.artifactId} projectId={projectId} artifact={artifact}
                  evaluationId={item.evaluation?.evaluationId} />)}
              </ul></section>}
                  </div>
                </td></tr>}
              </Fragment>;
            })}
          </tbody>
        </table>
      </div> : <p className="text-sm text-foreground-muted">{t('evaluation.benchmarkResultView.noResultsMatchTheSelectedFilters')}</p>
    )}
    {report && !error && <div className="flex items-center gap-2 text-sm">
      <Button type="button" size="sm" variant="outline" disabled={loading || report.pagination.page <= 1}
        onClick={() => { setPage(report.pagination.page - 1); setExpanded(undefined); }}>{t('evaluation.benchmarkResultView.previousPage')}</Button>
      <span>{t('evaluation.benchmarkResultView.pageItems', { page: report.pagination.page, total: report.pagination.total })}</span>
      <Button type="button" size="sm" variant="outline"
        disabled={loading || report.pagination.page * report.pagination.pageSize >= report.pagination.total}
        onClick={() => { setPage(report.pagination.page + 1); setExpanded(undefined); }}>{t('evaluation.benchmarkResultView.nextPage')}</Button>
    </div>}
  </section>;
}

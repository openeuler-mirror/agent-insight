'use client';

import Link from 'next/link';
import { useCallback, useState, type ReactNode } from 'react';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { createEvaluationInsightsApi, type QualityReport, type QualityWindow } from '@/lib/api/evaluation-insights';
import { qualityBucketRange } from '@/lib/quality-trend';
import { formatMetric, InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';
import { QualityTrendChart } from './QualityTrendChart';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationInsightsApi();
const dimensionNames = (t: Translate) => ({ process: t('evaluation.qualityInsights.process'), cost: t('evaluation.qualityInsights.cost'), error: t('evaluation.qualityInsights.errors') });
const severityNames = (t: Translate) => ({ high: t('evaluation.qualityInsights.high'), medium: t('evaluation.qualityInsights.medium'), low: t('evaluation.qualityInsights.low') });
const sections = [
  { id: 'verdict', title: 'qualitySummary' }, { id: 'analysis', title: 'qualityDimensions' },
  { id: 'problems', title: 'issuesLabel' }, { id: 'cost', title: 'qualityTrends' },
  { id: 'process', title: 'processDetails' }, { id: 'exec', title: 'executionDetails' },
] as const;
type QualitySection = typeof sections[number]['id'];
type FoldableSection = Extract<QualitySection, 'cost' | 'process' | 'exec'>;

function QualityExecutions({ projectId, agent, skill, from, to }: {
  projectId: string; agent: string; skill: string; from: string; to: string;
}) {
  const { t, localeTag } = useI18n();
  const [page, setPage] = useState(1);
  const read = useCallback((signal: AbortSignal) => api.qualityExecutions(projectId, { agent, skill, from, to, page }, signal),
    [projectId, agent, skill, from, to, page]);
  const result = useInsightRead(read);
  const data = result?.data;
  return (
    <section className="space-y-2">
      <p className="text-xs text-foreground-muted">
        {t('evaluation.qualityInsights.to', { value1: new Date(from).toLocaleString(localeTag), value2: new Date(to).toLocaleString(localeTag) })}
      </p>
      <InsightReadState state={result} loading={t('evaluation.qualityInsights.loadingExecutionDetails')} />
      {data && (data.records.length ? (
        <div className="overflow-auto rounded-md border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-background-secondary"><tr>
              {[t('evaluation.qualityInsights.input'), t('evaluation.qualityInsights.time'), t('evaluation.qualityInsights.score'), t('evaluation.qualityInsights.toolCallsErrors'), t('evaluation.qualityInsights.modelCalls'), 'Token', t('evaluation.qualityInsights.latency'), t('evaluation.qualityInsights.cost')].map(label =>
                <th key={label} scope="col" className="whitespace-nowrap p-2">{label}</th>,
              )}
            </tr></thead>
            <tbody>
              {data.records.map(item => (
                <tr key={item.id} className="border-t border-border">
                  <td className="max-w-72 break-words p-2">
                    {item.traceId ? <Link href={'/trace/' + encodeURIComponent(item.traceId)} className="text-primary hover:underline">
                      {item.query || t('evaluation.qualityInsights.viewTrace')}</Link> : item.query || '—'}
                  </td>
                  <td className="whitespace-nowrap p-2">{new Date(item.timestamp).toLocaleString(localeTag)}</td>
                  <td className="p-2">{formatMetric(item.quality_score, undefined, localeTag)}</td>
                  <td className="p-2">{item.tool_call_count} / {item.tool_call_error_count}</td>
                  <td className="p-2">{item.llm_call_count}</td>
                  <td className="p-2">{formatMetric(item.tokens, undefined, localeTag)}</td>
                  <td className="whitespace-nowrap p-2">{formatMetric(item.latency, ' ms', localeTag)}</td>
                  <td className="whitespace-nowrap p-2">{formatMetric(item.cost, ' USD', localeTag)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-foreground-muted">{t('evaluation.qualityInsights.noExecutionDetailsForThisTime')}</p>)}
      {(page > 1 || (data && data.total > 20)) && (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={page < 2 || !result} onClick={() => setPage(value => value - 1)}>{t('evaluation.qualityInsights.previousPage')}</Button>
          <span className="text-sm text-foreground-muted">{t('evaluation.qualityInsights.page', { page: page })}</span>
          <Button size="sm" variant="outline" disabled={!data || page * 20 >= data.total}
            onClick={() => setPage(value => value + 1)}>{t('evaluation.qualityInsights.nextPage')}</Button>
        </div>
      )}
    </section>
  );
}

function QualitySummary({ report }: { report: QualityReport }) {
  const { t, localeTag } = useI18n();
  const statuses: Record<QualityReport['composite']['status'], string> = {
    '达标': t('evaluation.qualityInsights.statusMeetsTarget'),
    '关注': t('evaluation.qualityInsights.statusNeedsAttention'),
    '异常': t('evaluation.qualityInsights.statusAbnormal'),
  };
  const problemSources: Record<QualityReport['problems'][number]['source'], string> = {
    '错误': t('evaluation.qualityInsights.sourceError'),
    '评测': t('evaluation.qualityInsights.sourceEvaluation'),
  };
  return (
    <>
      <section id="verdict" className="scroll-mt-16 rounded-md border border-border p-4">
        <h2 className="font-semibold">{t('evaluation.qualityInsights.qualitySummary')}</h2>
        <p className="mt-2 text-sm">{t('evaluation.qualityInsights.overallScore')} <strong>{formatMetric(report.composite.score, undefined, localeTag)}</strong> {t('evaluation.qualityInsights.traces', { status: statuses[report.composite.status] ?? report.composite.status, n: report.meta.n })}</p>
        {report.composite.capped && report.composite.cappedReason && <p className="mt-1 text-sm text-foreground-muted">{report.composite.cappedReason}</p>}
        {report.meta.lowSample && <p className="mt-1 text-sm text-foreground-muted">{t('evaluation.qualityInsights.sampleSizeIsInsufficient')}</p>}
        {report.meta.truncated && <p className="mt-1 text-sm text-foreground-muted">{t('evaluation.qualityInsights.thisReportUsesASubsetOf')}</p>}
      </section>
      <section id="analysis" className="scroll-mt-16">
        <h2 className="mb-2 font-semibold">{t('evaluation.qualityInsights.qualityDimensions')}</h2>
        <ul className="grid gap-3 md:grid-cols-3">
          {(['process', 'cost', 'error'] as const).map(key => {
            const dimension = report.dimensions[key];
            return (
              <li key={key} className="rounded-md border border-border bg-background-secondary p-3 text-sm">
                <h3 className="font-medium">{dimensionNames(t)[key]}</h3>
                <p>{formatMetric(dimension.score, undefined, localeTag)} · {statuses[dimension.status] ?? dimension.status}</p>
                <p className="text-foreground-muted">{t('evaluation.qualityInsights.coverageValidSamples', { value1: formatMetric(dimension.coverage * 100, '%', localeTag), n: dimension.n })}</p>
                {dimension.signal && <p className="mt-1">{key === 'cost' && dimension.signal === '缺少成本达标阈值'
                  ? t('evaluation.qualityInsights.costThresholdMissing') : dimension.signal}</p>}
                {!!dimension.metrics?.length && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-primary">{t('evaluation.qualityInsights.viewMetrics')}</summary>
                    <ul className="mt-2 space-y-2">
                      {dimension.metrics.map(metric =>
                        <li key={metric.key}>
                          {metric.label} · {formatMetric(metric.score, undefined, localeTag)}
                          <span className="block text-xs text-foreground-muted">
                            {metric.naReason || t('evaluation.qualityInsights.coverage') + formatMetric(metric.coverage * 100, '%', localeTag) + ' · ' + metric.n + t('evaluation.qualityInsights.samples')}
                          </span>
                        </li>,
                      )}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <section id="problems" className="scroll-mt-16">
        <h2 className="mb-2 font-semibold">{t('evaluation.qualityInsights.issues', { total: report.problemCounts.total })}</h2>
        {report.problems.length ? (
          <ul className="space-y-2">
            {report.problems.map(problem => (
              <li key={problem.key} className="rounded-md border border-border p-3 text-sm">
                <p>{problem.key === 'TRACE_EXECUTION_ERRORS' && problem.desc === '执行存在错误或未获得满分'
                  ? t('evaluation.qualityInsights.traceExecutionErrors') : problem.desc}</p>
                <p className="mt-1 text-foreground-muted">{t('evaluation.qualityInsights.riskOccurrences', { source: problemSources[problem.source] ?? problem.source, attribution: problem.attribution, value3: severityNames(t)[problem.severity], frequency: problem.frequency })}</p>
                {problem.suggestedFix && <p className="mt-1">{problem.suggestedFix}</p>}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-foreground-muted">{t('evaluation.qualityInsights.noIssuesForThisTimeRange')}</p>}
      </section>
    </>
  );
}

function QualityEvidenceSection({ id, title, expanded, onToggle, children }: {
  id: FoldableSection;
  title: string;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return <section id={id} className="scroll-mt-16 rounded-xl border border-border bg-card">
    <h2 className="text-sm font-semibold">
      <button className="flex w-full items-center justify-between px-4 py-3 text-left" type="button"
        aria-expanded={expanded} aria-controls={id + '-content'} onClick={onToggle}>
        {title}<span className="text-xs text-primary">{t('evaluation.qualityInsights.' + (expanded ? 'collapse' : 'expand'))}</span>
      </button>
    </h2>
    <div id={id + '-content'} hidden={!expanded}>{expanded && <div className="border-t border-border p-4">{children}</div>}</div>
  </section>;
}

function QualityDetails({ projectId, agent, skill, report }: { projectId: string; agent: string; skill: string; report: QualityReport }) {
  const { t, localeTag } = useI18n();
  const [bucket, setBucket] = useState<string>();
  const [open, setOpen] = useState({ cost: false, process: false, exec: false });
  const range = (bucket && qualityBucketRange(bucket, report.trend.granularity, report.meta)) || report.meta;
  const process = report.dimensions.process;
  function jump(id: QualitySection) {
    if (id === 'cost' || id === 'process' || id === 'exec') setOpen(previous => ({ ...previous, [id]: true }));
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  }
  function toggle(id: FoldableSection) {
    setOpen(previous => ({ ...previous, [id]: !previous[id] }));
  }
  return (
    <div className="space-y-5">
      <nav aria-label={t('evaluation.qualityInsights.sections')} className="sticky top-0 z-20 flex flex-wrap gap-1.5 bg-background py-2">
        {sections.map(({ id, title }) => <button key={id} type="button" className="ai-btn-s rounded-full" onClick={() => jump(id)}>
          {t('evaluation.qualityInsights.' + title)}
        </button>)}
      </nav>
      <QualitySummary report={report} />
      <QualityEvidenceSection id="cost" title={t('evaluation.qualityInsights.qualityTrends')}
        expanded={open.cost} onToggle={() => toggle('cost')}>
        <QualityTrendChart trend={report.trend} selected={bucket} onSelect={point => {
          if (!point.n_traces || !qualityBucketRange(point.bucket_ts, report.trend.granularity, report.meta)) return;
          setBucket(point.bucket_ts);
          jump('exec');
        }} />
      </QualityEvidenceSection>
      <QualityEvidenceSection id="process" title={t('evaluation.qualityInsights.processDetails')}
        expanded={open.process} onToggle={() => toggle('process')}>
        <p className="mb-3 text-xs text-foreground-muted">{t('evaluation.qualityInsights.coverageValidSamples', {
          value1: formatMetric(process.coverage * 100, '%', localeTag), n: process.n,
        })}</p>
        {process.metrics?.length ? <ul className="space-y-3">
          {process.metrics.map(metric => <li key={metric.key} className="space-y-1.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{metric.label}</span>
              {metric.priority && <span className="rounded bg-background-secondary px-1.5 text-[10px] text-foreground-muted">{metric.priority}</span>}
              <span className="ml-auto tabular-nums">{formatMetric(metric.score, undefined, localeTag)}</span>
            </div>
            {metric.score === null ? <p className="text-xs text-foreground-muted">{metric.naReason || '—'}</p>
              : <progress className="h-1.5 w-full accent-primary" max={100} value={metric.score} aria-label={metric.label} />}
          </li>)}
        </ul> : <p className="text-sm text-foreground-muted">{t('evaluation.qualityInsights.noProcessDetails')}</p>}
      </QualityEvidenceSection>
      <QualityEvidenceSection id="exec" title={t('evaluation.qualityInsights.executionDetails')}
        expanded={open.exec} onToggle={() => toggle('exec')}>
        {bucket && <Button type="button" size="sm" variant="outline" className="mb-2" onClick={() => setBucket(undefined)}>
          {t('evaluation.qualityInsights.clearTrendBucket')}
        </Button>}
        <QualityExecutions key={JSON.stringify([range.from, range.to])} projectId={projectId} agent={agent} skill={skill}
          from={range.from} to={range.to} />
      </QualityEvidenceSection>
    </div>
  );
}

export function QualityInsights({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [selection, setSelection] = useState('');
  const [window, setWindow] = useState<QualityWindow>('1w');
  const [skill, setSkill] = useState('');
  const [refresh, setRefresh] = useState(0);
  const readOptions = useCallback((signal: AbortSignal) => api.qualityOptions(projectId, signal), [projectId]);
  const options = useInsightRead(readOptions);
  const agent = selection || options?.data?.agents[0]?.name || '';
  const readReport = useCallback((signal: AbortSignal) => {
    const config = { agent, window, skill };
    return api.qualityReport(projectId, config, signal);
  }, [projectId, agent, window, skill]);
  return (
    <>
      <WorkspaceTopBar title={t('evaluation.qualityInsights.qualityMonitoring')} actions={agent &&
        <Button size="sm" variant="outline" onClick={() => setRefresh(value => value + 1)}>{t('evaluation.qualityInsights.refresh')}</Button>
      } />
      <PageContainer variant="wide">
        <InsightReadState state={options} loading={t('evaluation.qualityInsights.loadingFilters')} />
        {options?.data && (
          <>
            {options.data.agents.length ? (
              <div className="mb-4 flex flex-wrap gap-3">
                <label className="grid gap-1 text-sm">Agent
                  <select value={agent} onChange={event => setSelection(event.target.value)} className={insightSelectClass}>
                    {options.data.agents.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                  </select>
                </label>
                <label className="grid gap-1 text-sm">{t('evaluation.qualityInsights.timeRange')}
                  <select value={window} onChange={event => setWindow(event.target.value as QualityWindow)} className={insightSelectClass}>
                    <option value="1d">{t('evaluation.qualityInsights.lastHours')}</option><option value="1w">{t('evaluation.qualityInsights.lastDays')}</option><option value="1m">{t('evaluation.qualityInsights.lastDays2')}</option>
                  </select>
                </label>
                <label className="grid gap-1 text-sm">Skill
                  <select value={skill} onChange={event => setSkill(event.target.value)} className={insightSelectClass}>
                    <option value="">{t('evaluation.qualityInsights.allSkills')}</option>
                    {options.data.skills.map(item => <option key={item}>{item}</option>)}
                  </select>
                </label>
              </div>
            ) : <p className="text-sm text-foreground-muted">{t('evaluation.qualityInsights.noAgentsAvailableForAnalysis')}</p>}
            {agent && <QualityReportPanel key={JSON.stringify([agent, window, skill, refresh])}
              readReport={readReport} projectId={projectId} agent={agent} skill={skill} />}
          </>
        )}
      </PageContainer>
    </>
  );
}

function QualityReportPanel({ readReport, projectId, agent, skill }: {
  readReport: (signal: AbortSignal) => Promise<QualityReport>; projectId: string; agent: string; skill: string;
}) {
  const { t } = useI18n();
  const result = useInsightRead(readReport);
  return (
    <>
      <InsightReadState state={result} loading={t('evaluation.qualityInsights.loadingQualityReport')} />
      {result?.data && (result.data.meta.empty ? <p className="text-sm text-foreground-muted">{t('evaluation.qualityInsights.noTracesMatchTheseFilters')}</p> :
        <QualityDetails report={result.data} projectId={projectId} agent={agent} skill={skill} />)}
    </>
  );
}

'use client';

import Link from 'next/link';
import { Activity, BarChart3, Download, Loader2, Tag } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { ObservationMetricChart } from '@/components/modules/observation/ObservationMetricChart';
import { VersionSelect } from '@/components/modules/observation/VersionSelect';
import { PageHeader, PageToolbar } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { reportClientUsage } from '@/lib/api/modules/foundation/usage/client-usage';
import { createEvaluationInsightsApi, type VersionCompare, type VersionFilters, type VersionTraces } from '@/lib/api/modules/evaluation/evaluation-insights';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { createTraceOperations } from '@/lib/api/modules/observation/trace-operations';
import { createVersionManagementApi } from '@/lib/api/modules/observation/version-management';
import { downloadBlob } from '@/lib/shared/client/download-blob';
import { cn } from '@/lib/shared/utils';
import type { MetricChartPoint } from '@/lib/modules/observation/metric-chart';
import { formatMetric, InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';

const api = createEvaluationInsightsApi();
const traceApi = createTraceOperations();
const tagApi = createVersionManagementApi();
const windows = [
  ['1h', 3_600_000, 'evaluation.versionAnalysis.lastHour'],
  ['1d', 86_400_000, 'evaluation.versionAnalysis.lastHours'],
  ['7d', 604_800_000, 'evaluation.versionAnalysis.lastDays'],
  ['30d', 2_592_000_000, 'evaluation.versionAnalysis.lastDays2'],
  ['all', 0, 'common.allTime'],
] as const;
const metrics = [
  ['taskCompletionScoreAvg', 'taskCompletionScore', 'evaluation.versionAnalysis.averageTaskCompletion', ''],
  ['avgTokens', 'tokens', 'evaluation.versionAnalysis.averageTokens', ''],
  ['p95LatencySec', 'latencySec', 'evaluation.versionAnalysis.p95Latency', ' s'],
  ['avgCost', 'cost', 'evaluation.versionAnalysis.averageCost', ' USD'],
] as const;
type Metric = typeof metrics[number][0];
type Window = typeof windows[number][0];
type Version = VersionCompare['versions'][number];
const chartColors = { taskCompletionScoreAvg: 'success', avgTokens: 'warning', p95LatencySec: 'primary', avgCost: 'foreground-muted' } as const;
const traceMetricLabels = { taskCompletionScoreAvg: 'metrics.taskCompletion', avgTokens: 'metrics.tokens', p95LatencySec: 'metrics.latency', avgCost: 'metrics.cost' } as const;
const exportMetric = { taskCompletionScoreAvg: 'taskCompletion', avgTokens: 'tokens', p95LatencySec: 'latency', avgCost: 'cost' } as const;
const percentage = (value: number | null, locale: string) => formatMetric(value === null ? null : value * 100, '%', locale);

function formatChartMetric(value: number | null | undefined, metric: Metric, locale: string, tick = false) {
  if (value == null || !Number.isFinite(value)) return '—';
  const number = (amount: number, decimals: number, fixed = true) => amount.toLocaleString(locale, {
    minimumFractionDigits: fixed ? decimals : 0, maximumFractionDigits: decimals,
  });
  switch (metric) {
    case 'taskCompletionScoreAvg': {
      const suffix = locale.startsWith('zh') ? tick ? '分' : ' 分' : ' pts';
      return number(value, tick ? 0 : 1) + suffix;
    }
    case 'avgTokens':
      if (value >= 1_000_000) return number(value / 1_000_000, value >= 10_000_000 ? 0 : 1, false) + 'M';
      if (value >= 1_000) return number(value / 1_000, value >= 100_000 ? 0 : 1, false) + 'k';
      return number(value, 0);
    case 'p95LatencySec':
      if (value < 1) return number(value * 1000, 0) + 'ms';
      if (value < 60) return number(value, value < 10 ? 1 : 0) + 's';
      return number(value / 60, value < 600 ? 1 : 0) + 'm';
    case 'avgCost':
      return '$' + number(value, value < 0.01 ? 5 : 4);
  }
}

function scopedOptions(initial: string, options: readonly string[], all: string) {
  return [{ value: '', label: all },
    ...[...new Set(initial ? [...options, initial] : options)].map(value => ({ value, label: value }))];
}

function SummaryCards({ data, currentWindow }: { data: VersionCompare; currentWindow: string }) {
  const { t, localeTag } = useI18n();
  const { summary } = data;
  const cards = [
    { label: t('observation.version-management.version-tag'), value: summary.versionTagCount.toLocaleString(localeTag), tone: 'text-foreground', detail: '' },
    { label: t('evaluation.versionAnalysis.totalTraces'), value: summary.traceCount.toLocaleString(localeTag), tone: 'text-foreground', detail: currentWindow },
    ...metrics.map(([key, , title, suffix], index) => ({
      label: t(title), value: formatMetric(summary[key], suffix, localeTag),
      tone: ['text-success', 'text-warning', 'text-foreground', 'text-foreground'][index],
      detail: currentWindow,
    })),
  ];
  return <section className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-6" aria-label={t('evaluation.versionAnalysis.overview')}>
    {cards.map(card => <div key={card.label} className="rounded-md border border-border bg-card p-3">
      <div className="text-xs text-foreground-muted">{card.label}</div>
      <div className={cn('mt-1 text-lg font-semibold tabular-nums', card.tone)}>{card.value}</div>
      {card.detail && <div className="mt-1 text-xs text-foreground-muted">{card.detail}</div>}
    </div>)}
  </section>;
}

function MetricSelector({ value, onChange }: { value: Metric; onChange: (value: Metric) => void }) {
  const { t } = useI18n();
  return <div className="inline-flex flex-wrap gap-1 rounded-md border border-border bg-background p-1">
    {metrics.map(([metric, , label]) => <button type="button" key={metric} aria-pressed={metric === value} onClick={() => onChange(metric)}
      className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs font-medium text-foreground-muted hover:bg-background-secondary hover:text-foreground aria-pressed:bg-primary-subtle aria-pressed:text-primary">
      <span className="size-2 rounded-full" aria-hidden style={{ backgroundColor: 'var(--' + chartColors[metric] + ')' }} />
      {t(label)}
    </button>)}
  </div>;
}

const chartDetailsClass = 'rounded-md border border-border bg-card p-3 text-xs text-foreground shadow-lg';

function TracePointDetails({ trace, index, linked }: {
  trace: VersionTraces['traces'][number]; index: number; linked: boolean;
}) {
  const { t, localeTag } = useI18n();
  const finished = trace.traceStatus === 'success';
  return <div className={chartDetailsClass}>
    <div className="flex items-start justify-between gap-3">
      <div>
        <div className="font-semibold">Trace #{(index + 1).toLocaleString(localeTag)}</div>
        <div className="mt-0.5 text-[11px] text-foreground-muted">{new Date(trace.timestamp).toLocaleString(localeTag)}</div>
      </div>
      <span className={cn('shrink-0 rounded-sm border px-1.5 py-0.5 text-[11px] font-medium', finished
        ? 'border-success-border bg-success-subtle text-success' : 'border-error-border bg-error-subtle text-error')}>
        {t(finished ? 'tracePage.statusSuccess' : 'tracePage.statusRunning')}
      </span>
    </div>
    {trace.query && <p className="mt-2 line-clamp-2 break-words text-foreground-secondary">{trace.query}</p>}
    <dl className="mt-3 grid gap-1.5">
      {metrics.map(([metric, key]) => <div className="flex items-center justify-between gap-4" key={metric}>
        <dt className="inline-flex items-center gap-1.5 text-foreground-muted">
          <span className="size-2 rounded-full" aria-hidden style={{ backgroundColor: 'var(--' + chartColors[metric] + ')' }} />
          {t(traceMetricLabels[metric])}
        </dt>
        <dd className="font-semibold tabular-nums">{formatChartMetric(trace[key], metric, localeTag)}</dd>
      </div>)}
    </dl>
    {linked && <p className="mt-2 border-t border-border pt-2 text-[11px] font-medium text-primary">
      {t('evaluation.versionAnalysis.openTraceHint')}
    </p>}
  </div>;
}

function VersionTable({ versions, selected, select, colors }: {
  versions: readonly Version[];
  selected: string;
  select: (tagId: string) => void;
  colors: ReadonlyMap<string, string>;
}) {
  const { t, localeTag } = useI18n();
  const columns = ['evaluation.versionAnalysis.selectedVersion', 'observation.version-management.description',
    'evaluation.versionAnalysis.traces', 'evaluation.versionAnalysis.averageTaskCompletion',
    'evaluation.versionAnalysis.scoreCoverage', 'evaluation.versionAnalysis.runSuccessRate', 'evaluation.versionAnalysis.averageTokens',
    'evaluation.versionAnalysis.p95Latency', 'evaluation.versionAnalysis.averageCost'];
  return <div className="overflow-x-auto">
    <table className="w-full min-w-[760px] text-left text-sm">
      <thead className="bg-background-secondary text-xs text-foreground-muted"><tr>
        {columns.map(key => <th key={key} scope="col" className="whitespace-nowrap px-3 py-2.5">{t(key)}</th>)}
      </tr></thead>
      <tbody>
        {versions.map(({ tag, ...item }) => <tr key={tag.id} onClick={() => select(tag.id)}
          className={cn('cursor-pointer border-t border-border tabular-nums hover:bg-background-secondary', selected === tag.id && 'bg-primary-subtle')}>
          <th scope="row" className="max-w-60 px-3 py-2 font-medium">
            <button type="button" aria-pressed={selected === tag.id} className="inline-flex max-w-full cursor-pointer items-center gap-2 text-left">
              {colors.has(tag.id) && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: colors.get(tag.id) }} />}
              <span className="truncate">{tag.name}</span>
            </button>
          </th>
          <td className="px-3 py-2">
            <span className="line-clamp-2 max-w-[260px]">{tag.description || t('evaluation.versionAnalysis.noDescription')}</span>
          </td>
          {[item.traceCount.toLocaleString(localeTag), formatMetric(item.taskCompletionScoreAvg, '', localeTag),
            percentage(item.taskCompletionScoreCoverage, localeTag), percentage(item.runSuccessRate, localeTag),
            formatMetric(item.avgTokens, '', localeTag), formatMetric(item.p95LatencySec, ' s', localeTag),
            formatMetric(item.avgCost, ' USD', localeTag)].map((value, index) => <td className="whitespace-nowrap px-3 py-2" key={columns[index + 2]}>{value}</td>)}
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function TraceDetails({ projectId, tagId, filters, version, options, select, metric, setMetric, questions }: {
  projectId: string;
  tagId: string;
  filters: VersionFilters;
  version?: Version;
  options: readonly Version[];
  select: (value: string) => void;
  metric: Metric;
  setMetric: (value: Metric) => void;
  questions: VersionCompare['questions'];
}) {
  const { t, localeTag } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.versionTraces(projectId, tagId, filters, signal), [projectId, tagId, filters]);
  const result = useInsightRead(read, !!tagId);
  const data = result?.data;
  const traces = [...(data?.traces ?? [])].reverse();
  const [, traceKey, metricLabel] = metrics.find(([key]) => key === metric) ?? metrics[0];
  const points = traces.map((item, index) => ({
    at: index, label: (index + 1).toLocaleString(localeTag), values: { [metric]: item[traceKey] },
  }));
  const compact = version ? [
    [t('evaluation.versionAnalysis.traces'), version.traceCount.toLocaleString(localeTag)],
    ...metrics.map(([key, , label, unit]) => [t(label), formatMetric(version[key], unit, localeTag)]),
    [t('evaluation.versionAnalysis.runSuccessRate'), percentage(version.runSuccessRate, localeTag)],
  ] : [];
  const traceHref = (id: string) => {
    const [traceId, spanId] = id.split(':');
    return '/trace/' + encodeURIComponent(traceId) + (spanId ? '?spanId=' + encodeURIComponent(spanId) : '');
  };
  function markerLink(point: MetricChartPoint) {
    const target = traces[point.at]?.id;
    const value = point.values[metric];
    return target && typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? { href: traceHref(target), label: `${t('evaluation.versionAnalysis.viewTrace')} #${point.label}` } : undefined;
  }
  const headers = ['evaluation.versionAnalysis.traceTime', 'evaluation.versionAnalysis.traceStatus', 'evaluation.versionAnalysis.taskInput', 'evaluation.versionAnalysis.averageTaskCompletion',
    'evaluation.versionAnalysis.averageTokens', 'evaluation.versionAnalysis.p95Latency', 'evaluation.versionAnalysis.averageCost', 'evaluation.versionAnalysis.viewTrace'];

  return <div className="space-y-4">
    <section className="rounded-md border border-border bg-card p-4">
      <h2 className="mb-3 text-sm font-semibold">{t('evaluation.versionAnalysis.detailOverview')}</h2>
      <div className="flex flex-wrap items-start gap-4">
        <VersionSelect label={t('evaluation.versionAnalysis.selectedVersion')} value={tagId} onChange={select}
          options={options.map(item => ({
            value: item.tag.id,
            label: item.traceCount ? t('evaluation.versionAnalysis.message145', {
              label: item.tag.name, traceCount: item.traceCount.toLocaleString(localeTag),
            }) : item.tag.name,
          }))} />
        {compact.length > 0 && <dl className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          {compact.map(([label, value]) => <div key={label} className="rounded-md bg-background-secondary px-2.5 py-2 text-xs">
            <dt className="text-foreground-muted">{label}</dt><dd className="mt-1 font-medium tabular-nums">{value}</dd>
          </div>)}
        </dl>}
      </div>
    </section>
    <InsightReadState state={result} loading={t('evaluation.versionAnalysis.loadingTracesForThisVersion')} />
    {data && <>
      <section className="rounded-md border border-border bg-card p-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">{data.tag.name} · {t('evaluation.versionAnalysis.detailChartTitle')}</h2>
            <p className="mt-1 text-xs text-foreground-muted">{t('evaluation.versionAnalysis.detailChartHint')}</p>
          </div>
          <MetricSelector value={metric} onChange={setMetric} />
        </div>
        <ObservationMetricChart key={metric} title={t('evaluation.versionAnalysis.detailChartTitle')} points={points}
          ceiling={metric === 'taskCompletionScoreAvg' ? 100 : undefined}
          series={[{ key: metric, label: t(metricLabel), color: chartColors[metric] }]}
          format={value => formatChartMetric(value, metric, localeTag, true)}
          pointPresentation={{
            plotHeight: 192,
            markerColor: point => traces[point.at].traceStatus === 'running' ? 'error' : chartColors[metric],
            renderDetails: point => <TracePointDetails trace={traces[point.at]} index={point.at} linked={!!markerLink(point)} />,
            markerLink,
          }} />
      </section>
      {questions.length > 0 && <section className="overflow-hidden rounded-md border border-border bg-card">
        <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">{t('evaluation.versionAnalysis.questionCoverage')}</h2>
        <ul className="max-h-64 overflow-y-auto p-2">
          {questions.slice(0, 20).map(question => <li key={question.key} className="flex justify-between gap-3 px-2 py-2 text-sm">
            <span className="line-clamp-2 text-foreground-secondary">{question.label}</span>
            <span className="text-xs tabular-nums text-foreground-muted">{question.traceCount.toLocaleString(localeTag)}</span>
          </li>)}
        </ul>
      </section>}
      <section className="overflow-hidden rounded-md border border-border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold">{t('evaluation.versionAnalysis.traceDetails2')}</h2>
          <span className="text-xs text-foreground-muted">{t('evaluation.versionAnalysis.showingOfTraces', { length: data.traces.length, total: data.total })}</span>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[800px] text-left text-sm">
            <thead className="bg-background-secondary text-xs text-foreground-muted"><tr>
              {headers.map(key => <th className="whitespace-nowrap px-3 py-2.5" key={key} scope="col">{t(key)}</th>)}
            </tr></thead>
            <tbody>
              {data.traces.map(row => <tr key={row.id} className="border-t border-border hover:bg-background-secondary">
                <td className="whitespace-nowrap px-3 py-2 text-xs">{new Date(row.timestamp).toLocaleString(localeTag)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-xs">
                  <span className={cn('rounded-md border px-2 py-1', row.traceStatus === 'success'
                    ? 'border-success-border bg-success-subtle text-success' : 'border-warning-border bg-warning-subtle text-warning')}>
                    {t(row.traceStatus === 'success' ? 'evaluation.versionAnalysis.completed' : 'evaluation.versionAnalysis.inProgress')}
                  </span>
                </td>
                <td className="max-w-96 px-3 py-2">
                  <span className="line-clamp-2 text-foreground-secondary">{row.query || t('evaluation.versionAnalysis.noInputSummary')}</span>
                  {row.finalResult && <details className="mt-1 text-xs">
                    <summary className="cursor-pointer text-primary">{t('evaluation.versionAnalysis.viewOutput')}</summary>
                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all">{row.finalResult}</pre>
                  </details>}
                </td>
                {[formatMetric(row.taskCompletionScore, '', localeTag), formatMetric(row.tokens, '', localeTag),
                  formatMetric(row.latencySec, ' s', localeTag), formatMetric(row.cost, ' USD', localeTag)].map((value, index) =>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums" key={headers[index + 3]}>{value}</td>)}
                <td className="whitespace-nowrap px-3 py-2">
                  {row.traceId && <Link className="text-xs text-primary hover:underline" href={traceHref(row.id)}>{t('evaluation.versionAnalysis.viewTrace')}</Link>}
                </td>
              </tr>)}
              {data.traces.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-sm text-foreground-muted">
                {t('evaluation.versionAnalysis.noTraceVersionsMatchTheseFilters')}
              </td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>}
  </div>;
}

export function VersionAnalysis({ projectId, agent, framework }: { projectId: string; agent?: string; framework?: string }) {
  const { t, localeTag } = useI18n();
  const [scope, setScope] = useState<'main' | 'subagent'>('main');
  const [selectedAgent, setAgent] = useState(agent ?? '');
  const [selectedFramework, setFramework] = useState(framework ?? '');
  const [windowKey, setWindow] = useState<Window>('7d');
  const [question, setQuestion] = useState('');
  const [selected, setSelected] = useState('');
  const [view, setView] = useState<'compare' | 'detail'>('compare');
  const [metric, setMetric] = useState<Metric>('avgTokens');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>();
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);

  const readOptions = useCallback((signal: AbortSignal) => traceApi.filterOptions(projectId, signal), [projectId]);
  const options = useInsightRead(readOptions)?.data;
  const readTags = useCallback((signal: AbortSignal) => tagApi.tags(projectId, signal), [projectId]);
  const tags = useInsightRead(readTags)?.data;
  const colors = new Map(tags?.filter(tag => tag.kind === 'version').map(tag => [tag.id, tag.color]));
  const windowEntry = windows.find(([key]) => key === windowKey) ?? windows[2];
  const baseFilters: VersionFilters = useMemo(() => {
    const now = Date.now();
    return {
      scope, agent: selectedAgent, framework: selectedFramework,
      ...(windowEntry[1] ? { from: new Date(now - windowEntry[1]).toISOString(), to: new Date(now).toISOString() } : {}),
    };
  }, [scope, selectedAgent, selectedFramework, windowEntry]);
  const filters = useMemo(() => question ? { ...baseFilters, questionKey: question } : baseFilters, [baseFilters, question]);
  const readBase = useCallback((signal: AbortSignal) => api.compareVersions(projectId, baseFilters, signal), [projectId, baseFilters]);
  const base = useInsightRead(readBase);
  const readQuestion = useCallback((signal: AbortSignal) => api.compareVersions(projectId, filters, signal), [projectId, filters]);
  const filtered = useInsightRead(readQuestion, !!question);
  const result = question ? filtered : base;
  const data = result?.data;
  const versions = data?.versions ?? [];
  const version = versions.find(item => item.tag.id === selected) ?? versions.find(item => item.traceCount > 0) ?? versions[0];
  const tagId = version?.tag.id ?? '';
  if (data && tagId !== selected) setSelected(tagId);
  const questions = base?.data?.questions ?? [];
  const [, , metricLabel] = metrics.find(([key]) => key === metric) ?? metrics[0];
  const points = versions.map((item, index) => ({ at: index, label: item.tag.name, values: { [metric]: item[metric] } }));

  function changeScope(change: () => void) {
    exportRequest.current?.abort();
    setExportError(undefined);
    change();
  }

  function openVersion(value: string) {
    setSelected(value);
    setView('detail');
  }

  function chooseQuestion(value: string) {
    setQuestion(value);
    reportClientUsage('version-analysis', 'version.compare');
  }

  async function exportData() {
    if (!data || exportRequest.current) return;
    const controller = exportRequest.current = new AbortController();
    setExporting(true);
    setExportError(undefined);
    try {
      const selectedVersionDetails = tagId ? await api.versionTraces(projectId, tagId, baseFilters, controller.signal) : null;
      if (controller.signal.aborted) return;
      const exportedAt = new Date().toISOString();
      const report = {
        exportedAt,
        filters: {
          ...baseFilters,
          agent: selectedAgent || 'all',
          framework: selectedFramework || 'all',
          window: windowKey,
          questionKey: question || 'all',
          metric: exportMetric[metric],
        },
        versions, questions: data.questions,
        selectedVersion: version ?? null, selectedVersionDetails,
      };
      downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
        'version-analysis-' + exportedAt.replace(/[:.]/g, '-') + '.json');
    } catch (failure) {
      if (!controller.signal.aborted) setExportError(failure);
    } finally {
      exportRequest.current = null;
      setExporting(false);
    }
  }

  return <>
    <PageHeader title={t('nav.versionAnalysis')} description={t('evaluation.versionAnalysis.legacySubtitle')}
      actions={<Button type="button" variant="outline" size="sm" disabled={exporting || !data} onClick={() => void exportData()}>
        <Download className="size-4" aria-hidden />{t(exporting ? 'evaluation.versionAnalysis.exporting' : 'evaluation.versionAnalysis.exportData')}
      </Button>} />
    <PageToolbar className="items-center gap-2">
      <VersionSelect label={t('traceFilter.scope')} value={scope} active={scope === 'subagent'}
        options={[{ value: 'main', label: t('traceFilter.rootOnly') }, { value: 'subagent', label: t('traceFilter.childOnly') }]}
        onChange={value => changeScope(() => { setScope(value === 'subagent' ? 'subagent' : 'main'); setAgent(''); })} />
      <VersionSelect label={t('common.agent')} value={selectedAgent} active={!!selectedAgent}
        options={scopedOptions(selectedAgent, options?.agents ?? [], t('evaluation.versionAnalysis.allAgents'))}
        onChange={value => changeScope(() => setAgent(value))} />
      <VersionSelect label={t('evaluation.versionAnalysis.framework')} value={selectedFramework} active={!!selectedFramework}
        options={scopedOptions(selectedFramework, options?.frameworks ?? [], t('evaluation.versionAnalysis.allFrameworks'))}
        onChange={value => changeScope(() => setFramework(value))} />
      <VersionSelect label={t('evaluation.versionAnalysis.timeWindow')} value={windowKey} active={windowKey !== '7d'}
        options={windows.map(([value, , label]) => ({ value, label: t(label) }))}
        onChange={value => changeScope(() => setWindow(value))} />
    </PageToolbar>
    {exportError !== undefined && <p role="alert" className="mb-3 text-sm text-error">{errorMessage(exportError)}</p>}
    {base?.data && <SummaryCards data={data ?? base.data} currentWindow={t(windowEntry[2])} />}
    {!base ? <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-foreground-muted">
      <Loader2 className="size-4 animate-spin" aria-hidden />{t('evaluation.versionAnalysis.comparingVersions')}
    </div> : base.data === undefined ? <InsightReadState state={base} loading={t('evaluation.versionAnalysis.comparingVersions')} />
      : !base.data.versions.length ? <EmptyState icon={Tag} title={t('evaluation.versionAnalysis.noVersionTags')}
        description={t('evaluation.versionAnalysis.noVersionTagsHelp')} action={<Button asChild>
          <Link href="/version-management">{t('nav.versionManagement')}</Link>
        </Button>} />
      : !base.data.versions.some(item => item.traceCount > 0) ? <EmptyState icon={Activity}
        title={t('evaluation.versionAnalysis.noTraceVersionsMatchTheseFilters')} description={t('evaluation.versionAnalysis.noTaggedTracesHelp')} />
      : <div className="space-y-4">
        <div className="inline-flex rounded-md border border-border bg-background p-1 shadow-sm">
          {([['compare', BarChart3, 'versionComparison'], ['detail', Activity, 'versionDetail']] as const)
            .map(([key, Icon, label]) => <button type="button" key={key} onClick={() => setView(key)} aria-pressed={key === view}
              className={cn('inline-flex h-8 items-center gap-2 rounded-sm px-3 text-sm font-medium text-foreground-muted hover:text-foreground',
                key === view && 'bg-primary text-primary-foreground shadow-sm hover:text-primary-foreground')}>
              <Icon className="size-4" aria-hidden />{t('evaluation.versionAnalysis.' + label)}
            </button>)}
        </div>
        {view === 'compare' ? <div className="grid items-start gap-4 xl:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]">
          <section className="overflow-hidden rounded-md border border-border bg-card">
            <header className="border-b border-border px-4 py-3">
              <h2 className="text-sm font-semibold">{t('evaluation.versionAnalysis.compareObject')}</h2>
              <p className="mt-1 text-xs text-foreground-muted">{t('evaluation.versionAnalysis.compareHint')}</p>
            </header>
            <div className="max-h-[520px] overflow-y-auto p-2">
              <button type="button" aria-pressed={!question} onClick={() => chooseQuestion('')}
                className="mb-1 flex w-full justify-between gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-background-secondary aria-pressed:bg-primary-subtle aria-pressed:text-primary">
                <span>{t('evaluation.versionAnalysis.allTaskInputs')}</span>
                <span className="text-xs text-foreground-muted">{questions.length.toLocaleString(localeTag)}</span>
              </button>
              <div className="my-2 h-px bg-border" />
              {questions.slice(0, 80).map(item => <button type="button" key={item.key} aria-pressed={question === item.key}
                onClick={() => chooseQuestion(item.key)}
                className="mb-1 flex w-full justify-between gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-background-secondary aria-pressed:bg-primary-subtle aria-pressed:text-primary">
                <span className="line-clamp-2">{item.label}</span>
                <span className="shrink-0 text-xs text-foreground-muted">{item.traceCount.toLocaleString(localeTag)}</span>
              </button>)}
            </div>
          </section>
          <div className="min-w-0 space-y-4">
            <InsightReadState state={result} loading={t('evaluation.versionAnalysis.comparingVersions')} />
            {data && <>
              <section className="rounded-md border border-border bg-card p-4">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold">{t(question ? 'evaluation.versionAnalysis.trendSingle' : 'evaluation.versionAnalysis.trendAll')}</h2>
                    <p className="mt-1 text-xs text-foreground-muted">
                      {t('evaluation.versionAnalysis.traces')} · {versions.reduce((count, item) => count + item.traceCount, 0).toLocaleString(localeTag)}
                    </p>
                  </div>
                  <MetricSelector value={metric} onChange={setMetric} />
                </div>
                <ObservationMetricChart key={metric} title={t(metricLabel)} points={points}
                  ceiling={metric === 'taskCompletionScoreAvg' ? 100 : undefined}
                  series={[{ key: metric, label: t(metricLabel), color: chartColors[metric] }]}
                  format={value => formatChartMetric(value, metric, localeTag, true)}
                  pointPresentation={{
                    plotHeight: 288,
                    markerColor: () => chartColors[metric],
                    renderDetails: point => <div className={chartDetailsClass}>
                      <div className="font-semibold">{point.label}</div>
                      <div className="mt-1 tabular-nums text-foreground-muted">
                        {t(metricLabel)} {formatChartMetric(point.values[metric], metric, localeTag)}
                      </div>
                    </div>,
                  }}
                  onPointSelect={point => {
                    const id = versions[point.at]?.tag.id;
                    if (id) openVersion(id);
                  }} />
              </section>
              <section className="overflow-hidden rounded-md border border-border bg-card">
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
                  <h2 className="text-sm font-semibold">{t(question
                    ? 'evaluation.versionAnalysis.comparisonTableSingle' : 'evaluation.versionAnalysis.comparisonTableAll')}</h2>
                  <span className="text-xs text-foreground-muted">{t('evaluation.versionAnalysis.compareTableSort')}</span>
                </header>
                <VersionTable versions={versions} selected={tagId} select={setSelected} colors={colors} />
              </section>
            </>}
          </div>
        </div> : data ? <TraceDetails projectId={projectId} tagId={tagId} filters={baseFilters} version={version} options={versions}
          select={setSelected} metric={metric} setMetric={setMetric} questions={questions} />
          : <InsightReadState state={result} loading={t('evaluation.versionAnalysis.comparingVersions')} />}
      </div>}
  </>;
}

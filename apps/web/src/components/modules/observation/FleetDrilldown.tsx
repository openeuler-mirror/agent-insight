'use client';

import Link from 'next/link';
import { ArrowRight, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import type { FleetWindow } from '@/lib/api/modules/observation/agent-overview';
import { createFleetDrilldown, type FleetAgent, type FleetBreakdowns, type FleetReliability } from '@/lib/api/modules/observation/fleet-drilldown';
import { tracePageSizes } from '@/lib/api/modules/observation/trace-operations';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import { ObservationMetricChart, type ObservationChartSeries, type ObservationCategoryMark } from './ObservationMetricChart';
import { FleetCollaborationNetwork } from './FleetCollaborationNetwork';
import { TraceListPagination } from './TraceListPagination';

const api = createFleetDrilldown();
const count = (localeTag: string, value: number | null) => value === null ? '—' : value.toLocaleString(localeTag, { maximumFractionDigits: 3 });
const pct = (localeTag: string, value: number) => count(localeTag, value) + '%';
export type FleetTab = 'reliability' | 'performance' | 'model' | 'tool' | 'agent' | 'orchestration';

function FleetChart<Row>({ title, rows, label, series, ceiling, format, formatRight, integerLeftTicks, description, categoryMarks }: {
  title: string;
  rows: readonly Row[];
  label: (row: Row) => string;
  series: readonly (ObservationChartSeries & { key: keyof Row & string })[];
  ceiling?: number;
  format?: (value: number) => string;
  formatRight?: (value: number) => string;
  integerLeftTicks?: boolean;
  description?: string;
  categoryMarks?: readonly ObservationCategoryMark[];
}) {
  const points = rows.map((row, at) => ({
    at,
    label: label(row),
    values: Object.fromEntries(series.map(({ key }) => [key, typeof row[key] === 'number' ? row[key] : null])),
  }));
  return <ObservationMetricChart title={title} points={points} series={series} ceiling={ceiling} format={format} formatRight={formatRight}
    integerLeftTicks={integerLeftTicks} description={description} categoryMarks={categoryMarks} />;
}

function ranked<Row>(rows: readonly Row[], value: (row: Row) => number) {
  return [...rows].sort((left, right) => value(right) - value(left)).slice(0, 10);
}

const boxPercentiles = ['p10', 'p25', 'p50', 'p75', 'p90'] as const;

function ModelLatencyBoxPlot({ rows }: { rows: FleetBreakdowns['model']['box'] }) {
  const { t: translate, localeTag } = useI18n();
  const [active, setActive] = useState<string>();
  const boxes = rows.flatMap(row => {
    const values: number[] = boxPercentiles.flatMap(key => {
      const value = row[key];
      return value !== null && Number.isFinite(value) && value >= 0 ? [value] : [];
    });
    return values.length === boxPercentiles.length && values.every((value, index) => index === 0 || value >= values[index - 1])
      ? [{ model: row.model, values }] : [];
  });
  const maximum = Math.max(1, ...boxes.map(box => box.values[4]));
  const scale = (value: number) => Math.log10(1 + value) * 100 / Math.log10(1 + maximum);
  const description = (box: typeof boxes[number]) =>
    [box.model, ...boxPercentiles.map((key, index) => key.toUpperCase() + ' ' + count(localeTag, box.values[index]) + ' ms')].join(' · ');
  const selected = boxes.find(box => box.model === active);
  return <section className="min-w-0 space-y-2 rounded-md border border-border p-4">
    <h3 className="text-sm font-semibold">{translate('observation.fleet-drilldown.latency-boxplot-log-ms')}</h3>
    {!boxes.length ? <p className="text-sm text-foreground-muted">{translate('observation.fleet-drilldown.data-not-available')}</p> :
      <div className="space-y-1">
        {boxes.map(box => {
          const [p10, p25, p50, p75, p90] = box.values.map(scale);
          return <button type="button" key={box.model} title={description(box)} aria-label={description(box)}
            className="grid w-full grid-cols-[minmax(0,8rem)_minmax(0,1fr)] items-center gap-2 rounded px-1 py-1 text-xs focus-visible:outline-2 focus-visible:outline-primary"
            onFocus={() => setActive(box.model)} onPointerEnter={() => setActive(box.model)} onClick={() => setActive(box.model)}>
            <span className="truncate text-left">{box.model}</span>
            <span aria-hidden="true" className="relative block h-6">
              <span className="absolute top-1/2 border-t border-border" style={{ left: p10 + '%', width: p90 - p10 + '%' }} />
              <span className="absolute top-0.5 h-5 min-w-0.5 rounded-sm bg-primary/25" style={{ left: p25 + '%', width: p75 - p25 + '%' }} />
              <span className="absolute top-0.5 h-5 border-l-2 border-primary" style={{ left: p50 + '%' }} />
              {[p10, p90].map((position, index) => <span key={index} className="absolute top-2 h-2 border-l border-border" style={{ left: position + '%' }} />)}
            </span>
          </button>;
        })}
        <div className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-2 px-1 text-xs text-foreground-muted" aria-hidden="true">
          <span />
          <span className="flex justify-between"><span>0 ms</span><span>{count(localeTag, maximum)} ms</span></span>
        </div>
        <output className="block min-h-8 text-xs text-foreground-muted" aria-live="polite">
          {selected && description(selected)}
        </output>
      </div>}
  </section>;
}

export function PaginatedFleetTable<Row>({ title, rows, children }: {
  title: string;
  rows: readonly Row[];
  children: (visibleRows: readonly Row[], offset: number) => ReactNode;
}) {
  const { t: translate } = useI18n();
  const [requestedPage, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(tracePageSizes[0]);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(requestedPage, pageCount);
  if (page !== requestedPage) setPage(page);
  const offset = (page - 1) * pageSize;
  const visibleRows = rows.slice(offset, offset + pageSize);

  return <div className="min-w-0 space-y-2">
    {children(visibleRows, offset)}
    <nav aria-label={translate('dashboard.table.paginationLabel', { title })} className="pt-1">
      <TraceListPagination page={page} size={pageSize} total={rows.length} itemCount={visibleRows.length}
        hasMore={page < pageCount} onPage={setPage}
        onSize={size => { setPageSize(size); setPage(1); }} />
    </nav>
  </div>;
}

function MetricsTable({ title, headers, rows, hint, empty }: { title: string; headers: string[]; rows: ReactNode[][]; hint?: string; empty?: string }) {
  const { t: translate } = useI18n();
  return <section className="min-w-0 space-y-2">
    <h2 className="font-medium">{title}</h2>
    {hint && <p className="text-xs text-foreground-muted">{hint}</p>}
    {!rows.length ? <p className="text-sm text-foreground-muted">{empty ?? translate('observation.fleet-drilldown.data-not-available')}</p> :
      <PaginatedFleetTable title={title} rows={rows}>
        {(visibleRows, offset) => <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-background-secondary"><tr>{headers.map(header => <th key={header} className="p-2">{header}</th>)}</tr></thead>
            <tbody>{visibleRows.map((row, index) => <tr key={offset + index} className="border-t border-border">
              {row.map((cell, i) => <td key={i} className="p-2">{cell}</td>)}
            </tr>)}</tbody>
          </table>
        </div>}
      </PaginatedFleetTable>}
  </section>;
}

function Report({ error, loading }: { error: unknown; loading: boolean }) {
  const { t: translate } = useI18n();
  if (error !== undefined) return <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>;
  return loading ? <p role="status" className="text-sm text-foreground-muted">{translate('observation.fleet-drilldown.reading-observation-indicators')}</p> : null;
}

function runLink(run: { taskId: string; traceId?: string; executionId?: string }, label?: string) {
  const trace = run.traceId;
  const params = run.executionId ? { executionId: run.executionId } : { taskId: run.taskId };
  return <Link className="text-primary hover:underline" href={trace ? `/trace/${encodeURIComponent(trace)}` :
    `/diagnosis?${new URLSearchParams(Object.entries(params))}`}>{label || run.taskId || run.executionId}</Link>;
}

function SlowRuns({ runs }: { runs: FleetAgent['slowTraces'] }) {
  const { t, localeTag } = useI18n();
  return <div className="rounded-md border border-border bg-card p-4">
    <MetricsTable title={t('observation.fleet-drilldown.slow-traces')} hint={t('observation.fleet-drilldown.performance-slow-traces-description')}
      headers={['Trace', t('observation.fleet-drilldown.tasks'), t('observation.fleet-drilldown.duration-s'),
        t('observation.fleet-drilldown.drawer-average-model-time'), t('observation.fleet-drilldown.status')]}
      rows={runs.map(row => {
        const id = row.taskId || row.traceId || row.executionId || '';
        const traceHref = row.traceId ? '/trace/' + encodeURIComponent(row.traceId) :
          '/trace?' + new URLSearchParams(row.executionId ? { executionId: row.executionId } : { taskId: row.taskId });
        return [
          <Link href={traceHref} className="font-mono text-primary hover:underline" title={id} aria-label={id}>
            {id.length > 12 ? id.slice(0, 12) + '…' : id}
          </Link>,
          <span className="block max-w-64 truncate" title={row.query}>{row.query || '—'}</span>,
          <span className="font-mono text-warning">{count(localeTag, row.latency)}</span>,
          row.avgLlmMs === null ? '—' : <span className={row.avgLlmMs >= 5000 ? 'font-mono font-semibold text-error' : 'font-mono text-foreground-muted'}>
            {t('observation.fleet-drilldown.drawer-seconds-per-call', { seconds: (row.avgLlmMs / 1000).toLocaleString(localeTag,
              { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
          </span>,
          t(row.ok ? 'observation.fleet-drilldown.success' : 'observation.fleet-drilldown.failed'),
        ];
      })} />
  </div>;
}

function FleetPerformance({ data }: { data: FleetBreakdowns['performance'] }) {
  const { t, localeTag } = useI18n();
  const latencyBuckets = data.latHist.some(bucket => bucket.count > 0) ? data.latHist : [];
  const inputBuckets = data.ctxHist.some(bucket => bucket.count > 0) ? data.ctxHist : [];
  const marks = new Map<number, ObservationCategoryMark>();
  for (const percentile of [{ label: 'P50', value: data.latP50, color: 'primary' },
    { label: 'P95', value: data.latP95, color: 'error' }] as const) {
    const bucket = percentile.value < 1 ? '<1s' : '1s+';
    const at = latencyBuckets.findIndex(item => item.label === bucket);
    if (at < 0 || !Number.isFinite(percentile.value)) continue;
    const previous = marks.get(at);
    marks.set(at, previous ? { ...previous, label: `${previous.label} / ${percentile.label}` }
      : { at, label: percentile.label, color: percentile.color });
  }
  return <>
    <div className="grid gap-3 lg:grid-cols-2">
      <FleetChart title={t('observation.fleet-drilldown.latency-distribution')} rows={latencyBuckets} label={row => row.label}
        description={latencyBuckets.length ? t('observation.fleet-drilldown.performance-latency-description', {
          p50: count(localeTag, data.latP50) + 's', p95: count(localeTag, data.latP95) + 's',
        }) : t('observation.fleet-drilldown.performance-latency-missing')}
        series={[{ key: 'count', label: 'Trace', color: 'warning', bar: true }]} categoryMarks={[...marks.values()]} integerLeftTicks />
      <FleetChart title={t('observation.fleet-drilldown.performance-input-token-distribution')} rows={inputBuckets} label={row => row.label}
        description={t('observation.fleet-drilldown.performance-input-token-description')}
        series={[{ key: 'count', label: 'Trace', color: 'success', bar: true }]} integerLeftTicks />
    </div>
    <SlowRuns runs={data.slowTraces} />
  </>;
}

function FleetTools({ data }: { data: FleetBreakdowns['tool'] }) {
  const { t, localeTag } = useI18n();
  const toolLabel = (key: string) => t('observation.fleet-drilldown.' + key);
  const hasCalls = data.trend.some(row => row.calls > 0);
  const outcomeTrend = data.trend.map(row => ({ ...row, successRate: row.calls > 0 ? row.successRate : null }));
  const rate = (value: number) => pct(localeTag, value);
  const milliseconds = (value: number) => count(localeTag, value) + 'ms';
  const duration = (value: number | null) => value === null ? '—' : value < 1000 ? milliseconds(value)
    : (value / 1000).toLocaleString(localeTag, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 's';

  return <>
    <div className="grid gap-3 lg:grid-cols-2">
      <FleetChart title={toolLabel('tool-call-trends')} description={toolLabel('tool-call-description')}
        rows={hasCalls ? data.trend : []} label={row => row.label} integerLeftTicks
        series={[{ key: 'calls', label: toolLabel('call'), color: 'primary' }]} />
      <FleetChart title={toolLabel('success-rate-2')} description={toolLabel('tool-success-description')}
        rows={outcomeTrend} label={row => row.label} ceiling={100} format={rate}
        series={[{ key: 'successRate', label: toolLabel('success-rate-2'), color: 'success' }]} />
      <FleetChart title={toolLabel('average-latency-ms')} description={toolLabel('tool-latency-description')}
        rows={data.trend} label={row => row.label} format={milliseconds}
        series={[{ key: 'avgMs', label: toolLabel('average'), color: 'warning' }]} />
    </div>
    <div className="rounded-md border border-border bg-card p-4">
      <MetricsTable title={toolLabel('top-tools')} hint={toolLabel('tool-rank-description')} empty={toolLabel('tool-no-summary')}
        headers={[toolLabel('tool'), toolLabel('call'), toolLabel('success-rate-2'), toolLabel('tool-latency-coverage'),
          toolLabel('avg-latency'), 'P50', 'P95', 'P99']}
        rows={ranked(data.rank, row => row.calls).map(row => [
          row.tool, count(localeTag, row.calls),
          row.calls > 0 ? <span className={row.successRate < 95 ? 'font-semibold text-error' : 'text-success'}>{rate(row.successRate)}</span> : '—',
          row.calls > 0 ? <span className="text-foreground-muted" title={t('observation.fleet-drilldown.tool-latency-samples', {
            covered: count(localeTag, row.coveredN), calls: count(localeTag, row.calls),
          })}>{(row.coveredN / row.calls).toLocaleString(localeTag, { style: 'percent', maximumFractionDigits: 0 })}</span> : '—',
          duration(row.avgMs), duration(row.p50Ms), duration(row.p95Ms), duration(row.p99Ms),
        ])} />
    </div>
  </>;
}

const windowLabels = {
  '1d': 'observation.fleet-trends.last-24-hours',
  '1w': 'observation.fleet-trends.last-7-days',
  '1m': 'observation.fleet-trends.last-30-days',
} as const;

function DrawerMetrics({ stats, currency }: Pick<FleetAgent, 'stats' | 'currency'>) {
  const { t, localeTag } = useI18n();
  const average = (value: number) => stats.traces
    ? (value / stats.traces).toLocaleString(localeTag, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—';
  const decimals = stats.cost < 1 ? 4 : 2;
  const cost = stats.cost.toLocaleString(localeTag, { style: 'currency', currency, currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const items = [
    { label: 'drawer-traces', value: count(localeTag, stats.traces) },
    { label: 'drawer-success-rate', value: pct(localeTag, stats.successRate), tone: 'text-success' },
    { label: 'drawer-p95', value: count(localeTag, stats.p95Latency) + ' ' + t('observation.fleet-drilldown.sec'), tone: 'text-warning' },
    { label: 'drawer-tokens', value: count(localeTag, stats.totalTokens) },
    { label: 'cost', value: cost, tone: 'text-warning' },
    { label: 'drawer-tool-calls', value: count(localeTag, stats.toolCalls) },
    { label: 'model-call', value: count(localeTag, stats.llmCalls) },
    { label: 'drawer-average-tools', value: average(stats.toolCalls) },
    { label: 'drawer-average-models', value: average(stats.llmCalls) },
  ];
  return <dl className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2">
    {items.map(({ label, value, tone }) => <div key={label} className="rounded-lg border border-border bg-card px-3 py-2">
      <dt className="text-[11px] text-foreground-muted">{t('observation.fleet-drilldown.' + label)}</dt>
      <dd className={'mt-0.5 font-mono text-base font-bold tabular-nums ' + (tone ?? 'text-foreground')}>{value}</dd>
    </div>)}
  </dl>;
}

function DrawerRank({ title, color, items }: {
  title: string; color: 'success' | 'primary' | 'error'; items: { label: string; value: number }[];
}) {
  const { localeTag } = useI18n();
  if (!items.length) return null;
  const maximum = Math.max(1, ...items.map(item => item.value));
  return <section className="space-y-2 rounded-md border border-border p-4">
    <h3 className="text-sm font-semibold">{title}</h3>
    <ol className="space-y-1.5">
      {items.map(({ label, value }) => <li key={label} className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto] items-center gap-2 text-xs">
        <span className="truncate" title={label}>{label}</span>
        <span aria-hidden className="h-2 rounded-sm bg-background-secondary">
          <span className="block h-full rounded-sm" style={{ width: value / maximum * 100 + '%', background: 'var(--' + color + ')' }} />
        </span>
        <span className="font-mono tabular-nums">{count(localeTag, value)}</span>
      </li>)}
    </ol>
  </section>;
}

function DrawerSlowRuns({ runs }: { runs: FleetAgent['slowTraces'] }) {
  const { t, localeTag } = useI18n();
  if (!runs.length) return null;
  return <MetricsTable title={t('observation.fleet-drilldown.slow-traces')} headers={[
    'Trace', t('observation.fleet-drilldown.tasks'), t('observation.fleet-drilldown.duration-s'), t('observation.fleet-drilldown.drawer-average-model-time'),
  ]} rows={runs.map(row => {
    const id = row.taskId || row.traceId || row.executionId || '';
    const name = id.length > 10 ? id.slice(0, 10) + '…' : id;
    return [
      <span title={id} className="font-mono">{runLink(row, name)}</span>,
      <span className="block max-w-44 truncate" title={row.query}>{row.query || '—'}</span>,
      <span className="font-mono text-warning">{count(localeTag, row.latency)}</span>,
      row.avgLlmMs === null ? '—' : <span className={row.avgLlmMs >= 5000 ? 'font-mono font-semibold text-error' : 'font-mono text-foreground-muted'}>
        {t('observation.fleet-drilldown.drawer-seconds-per-call', { seconds: (row.avgLlmMs / 1000).toLocaleString(localeTag,
          { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
      </span>,
    ];
  })} />;
}

function AgentDrilldown({ projectId, window, name, platform, onClose }: {
  projectId: string; window: FleetWindow; name: string; platform?: string; onClose: () => void;
}) {
  const { t: translate, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [openedAt] = useState(Date.now);
  const [data, setData] = useState<FleetAgent>();
  const [error, setError] = useState<unknown>();
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    api.agent(projectId, window, name, controller.signal).then(
      value => { if (!controller.signal.aborted) setData(value); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    );
    return () => controller.abort();
  }, [projectId, window, name]);
  const traceFilters = new URLSearchParams({ agentName: name });
  if (platform) traceFilters.set('framework', platform);
  if (window === '1m') traceFilters.set('timeFrom', new Date(openedAt - 30 * 86_400_000).toISOString());
  else traceFilters.set('time', window === '1d' ? '24h' : '7d');
  return <dialog ref={dialog} aria-labelledby={title} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
    className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(560px,92vw)] max-w-none overflow-y-auto overscroll-contain border-l border-border bg-background p-0 text-foreground shadow-xl backdrop:bg-foreground/25">
    <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-background px-4 py-3">
      <h2 id={title} className="min-w-0">
        <span className="block text-[11px] text-foreground-muted">{translate('observation.fleet-drilldown.drawer-agent-details')} · {translate(windowLabels[window])}</span>
        <span className="block break-all font-semibold">{name}</span>
      </h2>
      <div className="flex shrink-0 gap-2">
        <Button variant="outline" size="sm" asChild><Link href={`/trace?${traceFilters}`}>
          {translate('observation.fleet-drilldown.view-trace')}<ArrowRight size={13} aria-hidden />
        </Link></Button>
        <Button type="button" variant="ghost" size="icon" aria-label={translate('observation.fleet-drilldown.close')}
          onClick={() => dialog.current?.close()}><X size={16} aria-hidden /></Button>
      </div>
    </header>
    <section className="space-y-4 p-4">
    {platform && <p className="text-xs text-foreground-muted">{translate('observation.fleet-drilldown.combined-agent-details')}</p>}
    <Report error={error} loading={!data} />
    {data && (data.found ? <>
      <DrawerMetrics stats={data.stats} currency={data.currency} />
      <FleetChart title={translate('observation.fleet-drilldown.drawer-trend')} rows={data.trend} label={row => row.label} series={[
        { key: 'calls', label: translate('observation.fleet-drilldown.drawer-calls-axis'), color: 'primary', bar: true },
        { key: 'latencyP95', label: translate('observation.fleet-drilldown.drawer-p95-axis'), color: 'warning', axis: 'right' },
      ]} integerLeftTicks formatRight={value => count(localeTag, value) + ' ' + translate('observation.fleet-drilldown.sec')} />
      <FleetChart title={translate('observation.fleet-drilldown.drawer-call-rate-trend')} rows={data.trend} label={row => row.label} series={[
        { key: 'avgTools', label: translate('observation.fleet-drilldown.average-tools'), color: 'primary' },
        { key: 'avgModels', label: translate('observation.fleet-drilldown.average-models'), color: 'success' },
      ]} />
      <FleetChart title={translate('observation.fleet-drilldown.drawer-step-trend')} rows={data.trend} label={row => row.label} series={[
        { key: 'avgSteps', label: translate('observation.fleet-drilldown.average-steps'), color: 'primary' },
      ]} />
      <DrawerRank title={translate('observation.fleet-drilldown.common-models')} color="success"
        items={ranked(data.topModels, row => row.tokens).slice(0, 6).map(row => ({ label: row.model, value: row.tokens }))} />
      <DrawerRank title={translate('observation.fleet-drilldown.drawer-tool-distribution')} color="primary"
        items={ranked(data.toolMix, row => row.calls).map(row => ({ label: row.tool, value: row.calls }))} />
      <DrawerRank title={translate('observation.fleet-drilldown.failure-details')} color="error"
        items={[...data.errTypes.tool.map(row => ({ label: row.label, value: row.count })),
          ...data.errTypes.judge.map(row => ({ label: translate('observation.fleet-drilldown.drawer-judged-error', { label: row.label }), value: row.count }))]} />
      <DrawerSlowRuns runs={data.slowTraces} />
    </> : <p className="text-sm text-foreground-muted">{translate('observation.fleet-drilldown.no-execution-data-for-this-agent-in-the')}</p>)}
    </section>
  </dialog>;
}

function ReliabilityKpis({ kpi }: { kpi: FleetReliability['kpi'] }) {
  const { t, localeTag } = useI18n();
  const cards = [
    { key: 'totalTraces', label: 'total-traces', value: count(localeTag, kpi.totalTraces), tone: 'text-foreground' },
    { key: 'faultTraces', label: 'anomalies-2', value: count(localeTag, kpi.faultTraces), tone: 'text-error' },
    { key: 'faultRate', label: 'anomaly-rate-2', value: pct(localeTag, kpi.faultRate), tone: 'text-error' },
    { key: 'recoveredTraces', label: 'recovered', value: count(localeTag, kpi.recoveredTraces), tone: 'text-success' },
    { key: 'recoveryRate', label: 'recovery-rate-2', value: pct(localeTag, kpi.recoveryRate), tone: 'text-success' },
    { key: 'unrecoveredTraces', label: 'not-recovered-2', value: count(localeTag, kpi.unrecoveredTraces), tone: 'text-warning' },
  ];
  return <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2.5">
    {cards.map(card => <div key={card.key} data-reliability-kpi={card.key} className="rounded-lg border border-border bg-card px-3.5 py-3">
      <dt className="text-xs text-foreground-muted">{t(`observation.fleet-drilldown.${card.label}`)}</dt>
      <dd className={'mt-1 font-mono text-[22px] leading-7 font-bold tabular-nums ' + card.tone}>{card.value}</dd>
    </div>)}
  </dl>;
}

const severityPresentation = new Map([
  ['critical', { label: 'observation.fleet-drilldown.severity-critical', color: 'bg-error' }],
  ['high', { label: 'evaluation.qualityInsights.high', color: 'bg-warning' }],
  ['medium', { label: 'evaluation.qualityInsights.medium', color: 'bg-primary' }],
  ['low', { label: 'evaluation.qualityInsights.low', color: 'bg-success' }],
]);

function SeverityShare({ severity, kpi }: Pick<FleetReliability, 'severity' | 'kpi'>) {
  const { t, localeTag } = useI18n();
  const labeled = severity.reduce((sum, row) => sum + row.count, 0);
  const reported = severity.map(({ label: level, count }) => {
    const meta = severityPresentation.get(level.toLowerCase());
    return { key: `reported:${level}`, level, label: meta ? t(meta.label) : level, color: meta?.color ?? 'bg-foreground-muted/60', count };
  });
  const buckets = [
    ...reported,
    { key: 'unlabeled', level: 'unlabeled', label: t('observation.fleet-drilldown.severity-unlabeled'), color: 'bg-foreground-muted/35', count: kpi.faultTraces - labeled },
    { key: 'no-anomaly', level: 'no-anomaly', label: t('observation.fleet-drilldown.severity-no-anomaly'), color: 'bg-foreground-muted', count: kpi.totalTraces - kpi.faultTraces },
  ].filter(bucket => bucket.count > 0).map(bucket => ({ ...bucket, share: bucket.count / kpi.totalTraces }));
  const percent = (value: number) => value.toLocaleString(localeTag, { style: 'percent', maximumFractionDigits: 1 });
  return <section data-reliability-severity="" className="min-w-0 space-y-2 rounded-md border border-border bg-card p-4">
    <h3 className="text-sm font-semibold">{t('observation.fleet-drilldown.severity-share')}</h3>
    <p className="text-xs text-foreground-muted">{t('observation.fleet-drilldown.severity-share-description')}</p>
    {buckets.length ? <>
      <div aria-hidden className="flex h-6 overflow-hidden rounded-md bg-background-secondary">
        {buckets.map(bucket => <span key={bucket.key} data-reliability-severity-segment="" className={bucket.color}
          style={{ width: `${bucket.share * 100}%` }} title={`${bucket.label} · ${count(localeTag, bucket.count)} · ${percent(bucket.share)}`} />)}
      </div>
      <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        {buckets.map(bucket => <li key={bucket.key} data-reliability-severity-bucket={bucket.level} data-count={bucket.count} className="flex items-center gap-1.5">
          <span aria-hidden className={'size-2 shrink-0 rounded-sm ' + bucket.color} />
          <span className="text-foreground-secondary">{bucket.label}</span>
          <span className="font-mono tabular-nums text-foreground-muted">{count(localeTag, bucket.count)} · {percent(bucket.share)}</span>
        </li>)}
      </ul>
    </> : <p className="text-sm text-foreground-muted">{t('observation.fleet-drilldown.data-not-available')}</p>}
  </section>;
}

function ReliabilityModes({ rows }: { rows: FleetReliability['modes'] }) {
  const { t, localeTag } = useI18n();
  const maxTotal = rows.reduce((maximum, row) => Math.max(maximum, row.total), 1);
  const segments = [
    { key: 'recovered', label: t('observation.fleet-drilldown.recovered'), color: 'bg-success' },
    { key: 'unrecovered', label: t('observation.fleet-drilldown.not-recovered-2'), color: 'bg-error' },
  ] as const;
  return <section className="min-w-0 space-y-2 rounded-md border border-border bg-card p-4">
    <h3 className="text-sm font-semibold">{t('observation.fleet-drilldown.fault-mode')}</h3>
    <p className="text-xs text-foreground-muted">{t('observation.fleet-drilldown.fault-mode-description')}</p>
    {rows.length ? <>
      <ul className="flex flex-wrap gap-3 text-xs text-foreground-secondary">
        {segments.map(segment => <li key={segment.key} className="flex items-center gap-1.5">
          <span aria-hidden className={'size-2 shrink-0 rounded-sm ' + segment.color} />{segment.label}
        </li>)}
      </ul>
      <ul className="space-y-3 py-1 text-xs">
        {rows.map(row => <li key={row.kind} data-reliability-mode={row.kind} data-recovered={row.recovered} data-unrecovered={row.unrecovered}
          className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] items-center gap-2">
          <span className="break-words font-medium">{row.kind}</span>
          <div className="min-w-0 space-y-1">
            <div className="flex h-4 overflow-hidden rounded-sm bg-background-secondary" aria-hidden>
              {segments.filter(segment => row[segment.key] > 0).map(segment => <span key={segment.key} data-reliability-mode-segment=""
                className={segment.color} style={{ width: `${100 * row[segment.key] / maxTotal}%` }} title={`${segment.label} · ${count(localeTag, row[segment.key])}`} />)}
            </div>
            <p className="break-words font-mono tabular-nums text-foreground-muted">
              {segments.map(segment => `${segment.label} ${count(localeTag, row[segment.key])}`).join(' · ')}
            </p>
          </div>
        </li>)}
      </ul>
    </> : <p className="text-sm text-foreground-muted">{t('observation.fleet-drilldown.no-recorded-fault-modes')}</p>}
  </section>;
}

function RecoveryShare({ recoveredTraces, unrecoveredTraces }: Pick<FleetReliability['kpi'], 'recoveredTraces' | 'unrecoveredTraces'>) {
  const { t, localeTag } = useI18n();
  const total = recoveredTraces + unrecoveredTraces;
  const recoveredShare = total ? recoveredTraces / total : 0;
  const segments = [
    { label: t('observation.fleet-drilldown.recovered'), count: recoveredTraces, color: 'var(--success)', offset: 0 },
    { label: t('observation.fleet-drilldown.not-recovered-2'), count: unrecoveredTraces, color: 'var(--error)', offset: recoveredShare },
  ];
  return <section className="min-w-0 space-y-2 rounded-md border border-border p-4">
    <h3 className="text-sm font-semibold">{t('observation.fleet-drilldown.recovery-distribution')}</h3>
    <p className="text-xs text-foreground-muted">{t('observation.fleet-drilldown.recovery-distribution-hint')}</p>
    {total > 0 ? <div className="flex min-h-40 flex-wrap items-center justify-evenly gap-4 p-2">
      <svg viewBox="0 0 180 180" width="180" height="180" aria-hidden="true" className="max-w-full">
        <circle cx="90" cy="90" r="65" fill="none" stroke="var(--border)" strokeWidth="22" />
        {segments.filter(segment => segment.count > 0).map(segment => {
          const share = 100 * segment.count / total;
          return <circle key={segment.label} cx="90" cy="90" r="65" fill="none" stroke={segment.color}
            strokeWidth="22" pathLength="100" strokeDasharray={`${share} ${100 - share}`}
            strokeDashoffset={-100 * segment.offset} transform="rotate(-90 90 90)">
            <title>{segment.label} {count(localeTag, segment.count)}</title>
          </circle>;
        })}
        <text x="90" y="83" textAnchor="middle" fill="var(--foreground-muted)" fontSize="11">{t('observation.fleet-drilldown.anomalies-2')}</text>
        <text x="90" y="109" textAnchor="middle" fill="var(--foreground)" fontSize="24" fontWeight="800">{count(localeTag, total)}</text>
      </svg>
      <dl className="flex min-w-32 max-w-48 flex-1 flex-col gap-3 text-xs">
        {segments.map(segment => <div key={segment.label} className="flex items-center gap-2">
          <dt className="flex items-center gap-2 text-foreground-secondary">
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: segment.color }} aria-hidden="true" />
            {segment.label}
          </dt>
          <dd className="ml-auto whitespace-nowrap font-mono font-semibold tabular-nums">
            {count(localeTag, segment.count)} · {(segment.count / total).toLocaleString(localeTag, { style: 'percent', maximumFractionDigits: 1 })}
          </dd>
        </div>)}
      </dl>
    </div> : <p className="grid min-h-40 place-items-center text-center text-sm text-foreground-muted">{t('observation.fleet-drilldown.no-recorded-anomalies')}</p>}
  </section>;
}

function RecentFaultTable({ rows }: { rows: FleetReliability['recentFaultTraces'] }) {
  const { t, localeTag } = useI18n();
  const recent = [...rows].sort((left, right) => Date.parse(right.ts) - Date.parse(left.ts)).slice(0, 20);
  return <div data-reliability-recent="" className="rounded-md border border-border bg-card p-4">
    <MetricsTable title={t('observation.fleet-drilldown.recent-anomalous-traces')}
      hint={t('observation.fleet-drilldown.recent-traces-description')} empty={t('observation.fleet-drilldown.no-recorded-anomalies')}
      headers={['Trace', t('common.agent'), t('observation.fleet-drilldown.platform'), t('observation.fleet-drilldown.fault-mode'),
        t('observation.fleet-drilldown.recovery-status'), t('observation.fleet-drilldown.timestamp'), t('tracePage.columnActions')]}
      rows={recent.map(row => {
        const recovered = row.recoveryStatus === 'recovered';
        const id = row.taskId || row.executionId;
        return [
          <span className="block max-w-36 truncate font-mono" title={id}>{id}</span>, row.agent || '—', row.platform || '—',
          row.faultMode && row.faultMode !== '-' ? row.faultMode : t('observation.fleet-drilldown.severity-unlabeled'),
          <span className={recovered ? 'font-medium text-success' : 'font-medium text-warning'}>
            {t(recovered ? 'observation.fleet-drilldown.recovered' : 'observation.fleet-drilldown.not-recovered-2')}
          </span>,
          <time dateTime={row.ts} className="text-foreground-muted">{new Date(row.ts).toLocaleString(localeTag)}</time>,
          runLink(row, t(row.traceId ? 'observation.agent-overview.view-trace' : 'nav.details') + ' →'),
        ];
      })} />
  </div>;
}

function Reliability({ projectId, window, refresh, selectAgent }: {
  projectId: string; window: FleetWindow; refresh: number; selectAgent: (name: string, platform: string) => void;
}) {
  const { t: translate, localeTag } = useI18n();
  const [data, setData] = useState<FleetReliability>();
  const [error, setError] = useState<unknown>();
  const [platform, setPlatform] = useState('');
  const [agent, setAgent] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    api.reliability(projectId, window, platform, agent, controller.signal).then(
      value => { if (!controller.signal.aborted) setData(value); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    ).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, window, platform, agent, refresh]);
  return <div className="space-y-4">
    <Report error={error} loading={loading} />
    {data && <>
      <section data-reliability-filters="" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{translate('observation.fleet-trends.reliability')}</h2>
          <p className="mt-0.5 text-xs text-foreground-muted">{translate('observation.fleet-drilldown.reliability-data-description')}</p>
        </div>
        <label className="flex items-center gap-1.5 text-xs text-foreground-muted">{translate('observation.fleet-drilldown.platform')}
          <select className="min-w-32 rounded-md border border-border bg-background px-2 py-1.5 text-foreground" value={platform} onChange={event => setPlatform(event.target.value)}>
          <option value="">{translate('observation.fleet-drilldown.all')}</option>{[...new Set([platform, ...data.filters.platforms])].filter(Boolean).map(value => <option value={value} key={value}>{value}</option>)}
        </select></label>
        <label className="flex items-center gap-1.5 text-xs text-foreground-muted">{translate('common.agent')}
          <select className="min-w-32 rounded-md border border-border bg-background px-2 py-1.5 text-foreground" value={agent} onChange={event => setAgent(event.target.value)}>
          <option value="">{translate('observation.fleet-drilldown.all')}</option>{[...new Set([agent, ...data.filters.agents])].filter(Boolean).map(value => <option value={value} key={value}>{value}</option>)}
        </select></label>
      </section>
      {!loading && error === undefined && <>
        <ReliabilityKpis kpi={data.kpi} />
        <div className="grid gap-3 lg:grid-cols-2">
          <FleetChart title={translate('observation.fleet-drilldown.anomaly-trend')} rows={data.trend} label={row => row.label} series={[
            { key: 'faults', label: translate('observation.fleet-drilldown.anomalies-2'), color: 'error' },
            { key: 'recovered', label: translate('observation.fleet-drilldown.recovered'), color: 'success' },
          ]} integerLeftTicks />
          <RecoveryShare recoveredTraces={data.kpi.recoveredTraces} unrecoveredTraces={data.kpi.unrecoveredTraces} />
        </div>
        <SeverityShare severity={data.severity} kpi={data.kpi} />
        <div className="grid gap-3 lg:grid-cols-2">
          <ReliabilityModes rows={data.modes} />
          <div className="min-w-0 rounded-md border border-border bg-card p-4">
            <MetricsTable title={translate('observation.fleet-drilldown.agent-reliability')} headers={[translate('common.agent'),
              translate('observation.fleet-drilldown.platform'), 'Trace', translate('observation.fleet-drilldown.anomalies-2'),
              translate('observation.fleet-drilldown.anomaly-rate-2'), translate('observation.fleet-drilldown.recovery-rate-2'),
              translate('tracePage.columnActions')]}
              rows={[...data.agents].sort((left, right) => right.faultRate - left.faultRate).map(row => [
                row.name, row.platform, count(localeTag, row.traces), count(localeTag, row.faults),
                <span className={row.faultRate > 0 ? 'text-error' : 'text-success'}>{pct(localeTag, row.faultRate)}</span>,
                row.faults ? <span className={row.recoveryRate === 100 ? 'text-success' : 'text-warning'}>{pct(localeTag, row.recoveryRate)}</span> : '—',
                <Button type="button" variant="ghost" size="sm" aria-label={row.name + ' ' + translate('observation.fleet-drilldown.view-agent')}
                  onClick={() => selectAgent(row.name, row.platform)}>{translate('observation.fleet-drilldown.view-agent')}</Button>,
              ])} />
          </div>
        </div>
        <section data-reliability-failures="" className="grid gap-3 rounded-md border border-border bg-card p-4 lg:grid-cols-2">
          <MetricsTable title={translate('observation.fleet-drilldown.execution-failures')}
            hint={translate('observation.fleet-drilldown.execution-failure-description')}
            headers={[translate('common.agent'), 'Trace', translate('observation.fleet-drilldown.failed'), translate('observation.fleet-drilldown.error-rate')]}
            rows={data.failureSupplement.failAgents.map(row => [row.name, row.total, row.fail, pct(localeTag, row.errorRate)])} />
          <MetricsTable title={translate('observation.fleet-drilldown.failure-details')}
            headers={[translate('observation.fleet-drilldown.type'), translate('observation.fleet-drilldown.number')]}
            rows={[...data.failureSupplement.errTypes.tool.map(row => [row.label, row.count]),
              ...data.failureSupplement.errTypes.judge.map(row => [translate('observation.fleet-drilldown.drawer-judged-error', { label: row.label }), row.count])]} />
        </section>
        <RecentFaultTable rows={data.recentFaultTraces} />
      </>}
    </>}
  </div>;
}

function BreakdownContent({ tab, data, selectAgent }: { tab: Exclude<FleetTab,'reliability'>; data: FleetBreakdowns; selectAgent: (name: string) => void }) {
  const { t: translate, localeTag } = useI18n();
  const agent = (name: string) => <Button onClick={() => selectAgent(name)} size="sm" variant="outline">{name}</Button>;
  if (tab === 'performance') return <FleetPerformance data={data.performance} />;
  if (tab === 'model') return <>
    <div className="grid gap-3 md:grid-cols-2">
      <FleetChart title={translate('observation.fleet-drilldown.model-call')} rows={ranked(data.model.callRank, row => row.calls)} label={row => row.model}
        series={[{ key: 'calls', label: translate('observation.fleet-drilldown.call'), color: 'primary', bar: true }]} />
      <FleetChart title={translate('observation.fleet-drilldown.token-composition')} rows={ranked(data.model.tokenComp, row => row.input + row.output)} label={row => row.model} series={[
        { key: 'input', label: translate('observation.fleet-drilldown.input'), color: 'primary', bar: true },
        { key: 'output', label: translate('observation.fleet-drilldown.output'), color: 'success', bar: true },
      ]} />
      <FleetChart title={translate('observation.fleet-drilldown.model-cost')} rows={ranked(data.model.costRank, row => row.cost)} label={row => row.model}
        series={[{ key: 'cost', label: translate('observation.fleet-drilldown.estimated-cost'), color: 'warning', bar: true }]} />
      <FleetChart title={translate('observation.fleet-drilldown.average-latency-ms')} rows={data.model.trend} label={row => row.label}
        series={[{ key: 'avgMs', label: translate('observation.fleet-drilldown.average'), color: 'warning' }]} />
      <FleetChart title={translate('observation.fleet-drilldown.token-s')} rows={data.model.trend} label={row => row.label}
        series={[{ key: 'tokPerSec', label: translate('observation.fleet-drilldown.token-s'), color: 'success' }]} />
      <FleetChart title={translate('observation.fleet-drilldown.call-latency-ms')} rows={ranked(data.model.latRank, row => row.p95Ms ?? -1)} label={row => row.model} series={[
        { key: 'p50Ms', label: 'P50', color: 'primary' },
        { key: 'p95Ms', label: 'P95', color: 'warning' },
        { key: 'p99Ms', label: 'P99', color: 'error' },
      ]} />
      <ModelLatencyBoxPlot rows={data.model.box} />
    </div>
    <MetricsTable title={translate('observation.fleet-drilldown.model-call')} headers={[translate('observation.fleet-drilldown.model'), translate('observation.fleet-drilldown.call')]} rows={data.model.callRank.map(row => [row.model,row.calls])} />
    <MetricsTable title={translate('observation.fleet-drilldown.token-composition')} headers={[translate('observation.fleet-drilldown.model'), translate('observation.fleet-drilldown.input'), translate('observation.fleet-drilldown.output')]} rows={data.model.tokenComp.map(row => [row.model,row.input,row.output])} />
    <MetricsTable title={translate('observation.fleet-drilldown.model-cost')} headers={[translate('observation.fleet-drilldown.model'), translate('observation.fleet-drilldown.estimated-cost')]} rows={data.model.costRank.map(row => [row.model,count(localeTag, row.cost)])} />
    {data.model.pricingMissingModels.length > 0 && <p className="text-sm text-foreground-muted">{translate('observation.fleet-drilldown.missing-unit-price')}{data.model.pricingMissingModels.join('、')}</p>}
    <MetricsTable title={translate('observation.fleet-drilldown.call-latency-ms')} headers={[translate('observation.fleet-drilldown.model'), translate('observation.fleet-drilldown.total-call'), translate('observation.fleet-drilldown.valid-sample'), translate('observation.fleet-drilldown.average'), 'P50', 'P95', 'P99']}
      rows={data.model.latRank.map(row => [row.model,row.calls,row.coveredN,count(localeTag, row.avgMs),count(localeTag, row.p50Ms),count(localeTag, row.p95Ms),count(localeTag, row.p99Ms)])} />
    <MetricsTable title={translate('observation.fleet-drilldown.latency-percentiles-ms')} headers={[translate('observation.fleet-drilldown.model'), 'P10', 'P25', 'P50', 'P75', 'P90']}
      rows={data.model.box.map(row => [row.model,count(localeTag, row.p10),count(localeTag, row.p25),count(localeTag, row.p50),count(localeTag, row.p75),count(localeTag, row.p90)])} />
    <MetricsTable title={translate('observation.fleet-drilldown.model-trends')} headers={[translate('observation.fleet-drilldown.period'), translate('observation.fleet-drilldown.average-latency-ms'), translate('observation.fleet-drilldown.token-s')]}
      rows={data.model.trend.map(row => [row.label,count(localeTag, row.avgMs),count(localeTag, row.tokPerSec)])} />
  </>;
  if (tab === 'tool') return <FleetTools data={data.tool} />;
  if (tab === 'agent') return <>
    <div className="grid gap-3 md:grid-cols-2">
      <FleetChart title={translate('observation.fleet-drilldown.agent-trends')} rows={data.agent.trend} label={row => row.label} series={[
        { key: 'avgTools', label: translate('observation.fleet-drilldown.average-tools'), color: 'primary' },
        { key: 'avgModels', label: translate('observation.fleet-drilldown.average-models'), color: 'success' },
        { key: 'avgSteps', label: translate('observation.fleet-drilldown.average-steps'), color: 'warning' },
      ]} />
      <FleetChart title={translate('observation.fleet-drilldown.agent-calls')} rows={ranked(data.agent.callRank, row => row.traces)} label={row => row.name}
        series={[{ key: 'traces', label: 'Trace', color: 'primary', bar: true }]} />
      <FleetChart title={translate('observation.fleet-drilldown.token-usage')} rows={ranked(data.agent.tokenRank, row => row.tokens)} label={row => row.name}
        series={[{ key: 'tokens', label: 'Token', color: 'success', bar: true }]} />
      <FleetChart title={translate('observation.fleet-drilldown.tokens-per-call')} rows={ranked(data.agent.unitTokenRank, row => row.avgTokens)} label={row => row.name}
        series={[{ key: 'avgTokens', label: 'Token', color: 'warning', bar: true }]} />
      <FleetChart title={translate('observation.fleet-drilldown.skill-calls')} rows={ranked(data.agent.skillRank, row => row.calls)} label={row => row.skill}
        series={[{ key: 'calls', label: translate('observation.fleet-drilldown.call'), color: 'primary', bar: true }]} />
    </div>
    <MetricsTable title={translate('observation.fleet-drilldown.agent-calls')} headers={[translate('common.agent'), 'Trace']} rows={data.agent.callRank.map(row => [agent(row.name),row.traces])} />
    <MetricsTable title={translate('observation.fleet-drilldown.token-usage')} headers={[translate('common.agent'), 'Token']} rows={data.agent.tokenRank.map(row => [agent(row.name),row.tokens])} />
    <MetricsTable title={translate('observation.fleet-drilldown.tokens-per-call')} headers={[translate('common.agent'), 'Trace', translate('observation.fleet-drilldown.average-tokens')]}
      rows={data.agent.unitTokenRank.map(row => [agent(row.name),row.traces,count(localeTag, row.avgTokens)])} />
    <MetricsTable title={translate('observation.fleet-drilldown.agent-trends')} headers={[translate('observation.fleet-drilldown.period'), translate('observation.fleet-drilldown.average-tools'), translate('observation.fleet-drilldown.average-models'), translate('observation.fleet-drilldown.average-steps')]}
      rows={data.agent.trend.map(row => [row.label,count(localeTag, row.avgTools),count(localeTag, row.avgModels),count(localeTag, row.avgSteps)])} />
    <MetricsTable title={translate('observation.fleet-drilldown.skill-calls')} headers={['Skill', translate('observation.fleet-drilldown.call')]} rows={data.agent.skillRank.map(row => [row.skill,row.calls])} />
  </>;
  return <>
    <FleetChart title={translate('observation.fleet-drilldown.orchestration-complexity')} rows={data.orchestration.complexityHist} label={row => row.label}
      series={[{ key: 'count', label: 'Trace', color: 'primary', bar: true }]} />
    <FleetCollaborationNetwork data={data.orchestration.collab} onAgent={selectAgent} />
    <MetricsTable title={translate('observation.fleet-drilldown.orchestration-complexity')} headers={[translate('observation.fleet-drilldown.agent-count'), 'Trace']} rows={data.orchestration.complexityHist.map(row => [row.label,row.count])} />
    <p className="text-sm text-foreground-muted">{translate('observation.fleet-drilldown.association')}{" "}{data.orchestration.collab.traceCount}{" "}{translate('observation.fleet-drilldown.traces')}{data.orchestration.collab.truncated ? translate('observation.fleet-drilldown.truncated') : ''}。</p>
    <MetricsTable title={translate('observation.fleet-drilldown.collaborative-nodes')} headers={[translate('common.agent'), translate('observation.fleet-drilldown.connection')]} rows={data.orchestration.collab.nodes.map(row => [agent(row.id),row.degree])} />
    <MetricsTable title={translate('observation.fleet-drilldown.collaborative-path')} headers={[translate('observation.fleet-drilldown.source-agent'), translate('observation.fleet-drilldown.target-agent'), translate('observation.fleet-drilldown.number')]}
      rows={data.orchestration.collab.edges.map(row => [agent(row.from),agent(row.to),row.weight])} />
  </>;
}

export function FleetDrilldown({ projectId, window, tab, refresh }: { projectId: string; window: FleetWindow; tab: FleetTab; refresh: number }) {
  const [data, setData] = useState<FleetBreakdowns>();
  const [error, setError] = useState<unknown>();
  const [agent, setAgent] = useState<{ name: string; platform?: string }>();
  useEffect(() => {
    if (tab === 'reliability') return;
    const controller = new AbortController();
    api.breakdowns(projectId, window, controller.signal).then(
      result => { if (!controller.signal.aborted) { setData(result); setError(undefined); } },
      failure => { if (!controller.signal.aborted) setError(failure); },
    );
    return () => controller.abort();
  }, [projectId, window, tab, refresh]);
  const selectAgent = (name: string, platform?: string) => setAgent({ name, platform });
  return <div className="space-y-5">
    {tab === 'reliability' ? <Reliability projectId={projectId} window={window} refresh={refresh} selectAgent={selectAgent} /> : <>
      <Report error={error} loading={!data} />
      {data && <BreakdownContent tab={tab} data={data} selectAgent={selectAgent} />}
    </>}
    {agent && <AgentDrilldown key={agent.name} {...agent} projectId={projectId} window={window} onClose={() => setAgent(undefined)} />}
  </div>;
}

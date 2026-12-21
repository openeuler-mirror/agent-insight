'use client';

import Link from 'next/link';
import { CircleHelp } from 'lucide-react';
import { FleetDrilldown, PaginatedFleetTable, type FleetTab } from './FleetDrilldown';
import { ObservationMetricChart, type ObservationChartSeries } from './ObservationMetricChart';
import { useEffect, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { createAgentOverviewApi, type FleetMetrics, type FleetTrends as TrendResponse, type FleetWindow } from '@/lib/api/modules/observation/agent-overview';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createAgentOverviewApi();
const tabs = (translate: Translate): { key: 'trends' | FleetTab; label: string }[] => ([
  { key: 'trends', label: translate('observation.fleet-trends.system-trends') }, { key: 'reliability', label: translate('observation.fleet-trends.reliability') },
  { key: 'performance', label: translate('observation.fleet-trends.performance') }, { key: 'model', label: translate('observation.fleet-trends.model-monitoring') }, { key: 'tool', label: translate('observation.fleet-trends.tool-monitoring') },
  { key: 'agent', label: translate('observation.fleet-trends.agent-monitoring') }, { key: 'orchestration', label: translate('observation.fleet-trends.multi-agent-orchestration') },
]);
const number = (localeTag: string, value: number) => value.toLocaleString(localeTag, { maximumFractionDigits: 2 });
const percent = (localeTag: string, value: number) => number(localeTag, value) + '%';
const seconds = (translate: Translate, localeTag: string, value: number) => number(localeTag, value) + translate('observation.fleet-trends.sec');
const money = (localeTag: string, value: number, currency: string) => value.toLocaleString(localeTag, {
  style: 'currency', currency, maximumFractionDigits: 6,
});
const metricCards: {
  key: keyof FleetMetrics;
  group: 'system' | 'tools' | 'models';
  label: string;
  format?: 'percentage' | 'duration' | 'currency';
  goodWhenUp?: boolean;
  tone?: string;
}[] = [
  { key: 'traces', group: 'system', label: 'trace-count' },
  { key: 'successRate', group: 'system', label: 'success-rate', format: 'percentage', goodWhenUp: true, tone: 'text-success' },
  { key: 'p95Latency', group: 'system', label: 'p95-end-to-end-latency', format: 'duration', goodWhenUp: false, tone: 'text-warning' },
  { key: 'activeAgents', group: 'system', label: 'active-agents' },
  { key: 'activeModels', group: 'system', label: 'active-models' },
  { key: 'toolCalls', group: 'tools', label: 'tool-call' },
  { key: 'toolErrorRate', group: 'tools', label: 'tool-error-rate', format: 'percentage', goodWhenUp: false, tone: 'text-error' },
  { key: 'totalTokens', group: 'models', label: 'total-tokens' },
  { key: 'llmCalls', group: 'models', label: 'model-call' },
  { key: 'cacheHitRate', group: 'models', label: 'cache-hit-rate', format: 'percentage', goodWhenUp: true, tone: 'text-success' },
  { key: 'totalCost', group: 'models', label: 'total-cost', format: 'currency', goodWhenUp: false, tone: 'text-warning' },
];

function FleetSummary({ trends }: { trends: TrendResponse }) {
  const { t, localeTag } = useI18n();
  return <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2.5">
    {metricCards.map(({ key, group, label, format, goodWhenUp, tone }) => {
      const current = trends.kpi.current[key];
      const previous = trends.kpi.previous[key];
      const delta = previous ? Math.round(((current - previous) / previous) * 1000) / 10 : undefined;
      const deltaTone = !delta || goodWhenUp === undefined ? 'text-foreground-muted' :
        (delta > 0) === goodWhenUp ? 'text-success' : 'text-error';
      const currentValue = format === 'percentage' ? percent(localeTag, current)
        : format === 'duration' ? seconds(t, localeTag, current)
        : format === 'currency' ? money(localeTag, current, trends.currency)
        : number(localeTag, current);
      return <div key={key} className="flex flex-col gap-1.5 rounded-[10px] border border-border bg-card px-3.5 py-3">
        <dt className="flex items-center gap-1.5 text-[11px] text-foreground-muted">
          <span className="shrink-0 text-[9px] opacity-70">{t('observation.fleet-trends.group-' + group)}</span>
          {t('observation.fleet-trends.' + label)}
        </dt>
        <dd className={`font-mono text-[22px] leading-none font-extrabold tabular-nums ${tone ?? 'text-foreground'}`}>{currentValue}</dd>
        <dd className={`text-[11px] ${deltaTone}`} title={t('observation.fleet-trends.previous-equivalent-period')}>
          {delta === undefined || delta === 0 ? <>{t('observation.fleet-trends.period-change')} {delta === 0 ? '±0%' : '—'}</>
            : <>{delta > 0 ? '▲' : '▼'} {percent(localeTag, Math.abs(delta))}<span className="ml-1 text-[9.5px] text-foreground-muted">{t('observation.fleet-trends.period-change')}</span></>}
        </dd>
      </div>;
    })}
  </dl>;
}

function FleetTrendCharts({ trends }: { trends: TrendResponse }) {
  const { t, localeTag } = useI18n();
  const time = new Intl.DateTimeFormat(localeTag, trends.granularity === 'hour'
    ? { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }
    : { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const points = trends.buckets.map(({ ts, label, ...values }) => ({
    at: Date.parse(ts), label: Number.isFinite(Date.parse(ts)) ? time.format(new Date(ts)) : label, values,
  }));
  if (!trends.buckets.some(bucket => bucket.traces || bucket.concurrencyPeak)) return null;
  const labels = (key: string) => t('observation.metric-chart.' + key);
  const series = (key: keyof TrendResponse['buckets'][number], label: string, color: ObservationChartSeries['color'], bar = false) =>
    ({ key, label, color, bar });
  const quantiles = (prefix: 'latency' | 'modelTime' | 'overhead') => ([
    series(`${prefix}P50`, 'P50', 'success'),
    series(`${prefix}P95`, 'P95', 'warning'),
    series(`${prefix}P99`, 'P99', 'error'),
  ]);
  const currency = (value: number) => money(localeTag, value, trends.currency);
  const duration = (value: number) => seconds(t, localeTag, value);
  return <div className="mb-4 grid gap-3 lg:grid-cols-2">
    <ObservationMetricChart title={labels('trace-traffic')} points={points} series={[
      series('success', t('observation.fleet-trends.success'), 'success', true), series('fail', t('observation.fleet-trends.failed'), 'error', true),
    ]} />
    <ObservationMetricChart title={labels('error-rate')} points={points} series={[series('errorRate', t('observation.fleet-trends.error-rate'), 'error')]}
      format={value => percent(localeTag, value)} reference={trends.errorThreshold === undefined ? undefined : {
        value: trends.errorThreshold, label: t('observation.metric-chart.error-threshold', { threshold: percent(localeTag, trends.errorThreshold) }),
      }} />
    <ObservationMetricChart title={labels('latency')} points={points} series={quantiles('latency')} format={duration} />
    <ObservationMetricChart title={labels('tokens')} points={points} series={[
      series('inputTokens', t('observation.fleet-trends.input-tokens'), 'primary', true),
      series('outputTokens', t('observation.fleet-trends.output-tokens'), 'success', true),
      series('totalTokens', t('observation.fleet-trends.total-tokens'), 'warning'),
    ]} />
    <ObservationMetricChart title={labels('cost')} points={points} series={[series('cost', t('observation.fleet-trends.cost'), 'warning')]} format={currency} />
    <ObservationMetricChart title={labels('tokens-per-trace')} points={points} series={[series('avgTokens', labels('tokens-per-trace'), 'primary')]} />
    <ObservationMetricChart title={labels('cost-per-trace')} points={points} series={[series('avgCost', labels('cost-per-trace'), 'warning')]} format={currency} />
    <ObservationMetricChart title={labels('model-time')} points={points} series={quantiles('modelTime')} format={duration} />
    <ObservationMetricChart title={labels('overhead-time')} points={points} series={quantiles('overhead')} format={duration} />
    <ObservationMetricChart title={labels('trace-concurrency')} points={points} series={[
      series('concurrencyPeak', labels('peak'), 'primary'), series('concurrencyAvg', labels('average'), 'success'),
    ]} />
  </div>;
}

function TrendMetrics({ trends }: { trends: TrendResponse }) {
  const { t: translate, localeTag } = useI18n();
  return (
    <>
      {trends.kpi.current.traces === 0 && <p className="mb-3 text-sm text-foreground-muted">{translate('observation.fleet-trends.no-traces-in-the-selected-period')}</p>}
      {trends.pricingMissingModels.length > 0 && (
        <p className="mb-3 break-words text-sm text-foreground-muted">{translate('observation.fleet-trends.pricing-is-unavailable-for-these-models-cost-estimates')}{trends.pricingMissingModels.join('、')}</p>
      )}
      <FleetTrendCharts trends={trends} />
      {trends.buckets.length ? (
        <PaginatedFleetTable title={translate('observation.fleet-trends.system-trends')} rows={trends.buckets}>
          {buckets => <div className="overflow-auto rounded-md border border-border">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="bg-background-secondary text-foreground-muted">
                <tr>
                  {[translate('observation.fleet-trends.period'), translate('observation.fleet-trends.trace-count'), translate('observation.fleet-trends.success'), translate('observation.fleet-trends.failed'), translate('observation.fleet-trends.error-rate'), translate('observation.fleet-trends.p50-latency'), translate('observation.fleet-trends.p95-latency'), translate('observation.fleet-trends.p99-latency'), 'Token', translate('observation.fleet-trends.cost')].map(label =>
                    <th key={label} scope="col" className="p-3">{label}</th>,
                  )}
                </tr>
              </thead>
              <tbody>
                {buckets.map(bucket => (
                  <tr key={bucket.ts} className="border-t border-border tabular-nums">
                    <th scope="row" className="p-3 font-medium"><time dateTime={bucket.ts}>{bucket.label}</time></th>
                    <td className="p-3">{number(localeTag, bucket.traces)}</td><td className="p-3">{number(localeTag, bucket.success)}</td>
                    <td className="p-3">{number(localeTag, bucket.fail)}</td><td className="p-3">{percent(localeTag, bucket.errorRate)}</td>
                    <td className="p-3">{seconds(translate, localeTag, bucket.latencyP50)}</td><td className="p-3">{seconds(translate, localeTag, bucket.latencyP95)}</td>
                    <td className="p-3">{seconds(translate, localeTag, bucket.latencyP99)}</td><td className="p-3">{number(localeTag, bucket.totalTokens)}</td>
                    <td className="p-3">{money(localeTag, bucket.cost, trends.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
        </PaginatedFleetTable>
      ) : <p className="text-sm text-foreground-muted">{translate('observation.fleet-trends.trends-are-not-available')}</p>}
    </>
  );
}

export function FleetTrends({ projectId }: { projectId: string }) {
  const { t: translate, localeTag } = useI18n();
  const [window, setWindow] = useState<FleetWindow>('1w');
  const [tab, setTab] = useState<'trends' | FleetTab>('trends');
  const [result, setResult] = useState<{ data: TrendResponse } | { error: unknown }>();
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    void api.trends(projectId, window, request.signal).then(
      data => { if (!request.signal.aborted) setResult({ data }); },
      error => { if (!request.signal.aborted) setResult({ error }); },
    );
    return () => request.abort();
  }, [projectId, window, refresh]);

  useEffect(() => {
    const timer = globalThis.setInterval(() => {
      if (document.visibilityState === 'visible') setRefresh(value => value + 1);
    }, 30_000);
    return () => globalThis.clearInterval(timer);
  }, []);

  const trends = result && 'data' in result ? result.data : undefined;
  const threshold = trends?.errorThreshold;
  const hasErrorAlert = trends && threshold !== undefined && trends.buckets.some(bucket => bucket.errorRate > threshold);
  const ranges = [
    ['1d', 'last-24-hours'], ['1w', 'last-7-days'], ['1m', 'last-30-days'],
  ] as const;

  return <div className="min-w-0">
    <WorkspaceTopBar title={translate('nav.dashboard')} actions={<>
      <span title={translate('observation.parity.dashboardMetricNote')} aria-label={translate('observation.parity.dashboardMetricNote')} role="img"
        className="mr-0.5 inline-flex text-foreground-muted"><CircleHelp size={14} aria-hidden /></span>
      <Button size="sm" variant="outline" className="h-7 rounded-full border-border px-2.5 text-[11px] text-foreground-muted shadow-none"
        onClick={() => setRefresh(value => value + 1)}>
        <span className="size-[7px] rounded-full bg-success" aria-hidden />
        {translate('observation.fleet-trends.live-refresh')}
      </Button>
      <div className="flex gap-1 rounded-lg border border-border bg-card p-0.5" aria-label={translate('observation.fleet-trends.time-range')}>
        {ranges.map(([range, label]) => <Button key={range} size="sm" type="button"
          variant={range === window ? 'default' : 'ghost'} aria-pressed={range === window}
          onClick={() => { if (range !== window) { setResult(undefined); setWindow(range); } }}>
          {translate('observation.fleet-trends.' + label)}
        </Button>)}
      </div>
    </>} />
    <div className="flex flex-col gap-4 p-[22px]">
      {!result && <p role="status" className="grid min-h-[122px] place-items-center rounded-xl border border-border bg-card text-xs text-foreground-muted">
        {translate('observation.fleet-trends.reading-system-trends')}</p>}
      {result && 'error' in result && <div role="alert" className="space-y-2 rounded-md border border-border p-4">
        <p className="break-words text-sm text-error">{errorMessage(result.error)}</p>
        {result.error instanceof ApiRequestError && result.error.status === 401 &&
          <Link href={'/login?' + new URLSearchParams({ returnTo: '/dashboard' })} className="text-sm text-primary hover:underline">{translate('observation.fleet-trends.connect-to-project')}</Link>}
      </div>}
      {trends && <FleetSummary trends={trends} />}
      <div className="flex flex-wrap gap-0.5 border-b border-border" aria-label={translate('observation.fleet-trends.dashboard-section')}>
        {tabs(translate).map(({ key, label }) => <button key={key} type="button" aria-pressed={key === tab}
          className={`relative -mb-px border-b-2 px-[15px] py-[9px] text-[12.5px] ${key === tab
            ? 'border-primary font-bold text-primary' : 'border-transparent font-medium text-foreground-secondary hover:text-foreground'}`}
          onClick={() => setTab(key)}>
          {label}
          {key === 'trends' && hasErrorAlert && <span className="absolute top-1.5 right-1 size-1.5 rounded-full bg-error"
            title={translate('observation.metric-chart.error-threshold', { threshold: percent(localeTag, trends?.errorThreshold ?? 0) })} />}
        </button>)}
      </div>
      {tab !== 'trends' ? <FleetDrilldown key={`${tab}:${window}`} tab={tab} projectId={projectId} window={window} refresh={refresh} />
        : trends && <TrendMetrics trends={trends} />}
    </div>
  </div>;
}

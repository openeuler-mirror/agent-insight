'use client';

import Link from 'next/link';
import { FleetDrilldown, type FleetTab } from './FleetDrilldown';
import { ObservationMetricChart, type ObservationChartSeries } from './ObservationMetricChart';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { createAgentOverviewApi, type FleetMetrics, type FleetTrends as TrendResponse, type FleetWindow } from '@/lib/api/agent-overview';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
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
const metrics = (translate: Translate, localeTag: string): { key: keyof FleetMetrics; label: string; format?: (value: number, currency: string) => string }[] => ([
  { key: 'traces', label: translate('observation.fleet-trends.trace-count') },
  { key: 'successRate', label: translate('observation.fleet-trends.success-rate'), format: ((...values: Parameters<typeof percent> extends [unknown, ...infer Rest] ? Rest : never) => percent(localeTag, ...values)) },
  { key: 'p95Latency', label: translate('observation.fleet-trends.p95-end-to-end-latency'), format: ((...values: Parameters<typeof seconds> extends [unknown, unknown, ...infer Rest] ? Rest : never) => seconds(translate, localeTag, ...values)) },
  { key: 'activeAgents', label: translate('observation.fleet-trends.active-agents') },
  { key: 'activeModels', label: translate('observation.fleet-trends.active-models') },
  { key: 'toolCalls', label: translate('observation.fleet-trends.tool-call') },
  { key: 'toolErrorRate', label: translate('observation.fleet-trends.tool-error-rate'), format: ((...values: Parameters<typeof percent> extends [unknown, ...infer Rest] ? Rest : never) => percent(localeTag, ...values)) },
  { key: 'llmCalls', label: translate('observation.fleet-trends.model-call') },
  { key: 'totalTokens', label: translate('observation.fleet-trends.total-tokens') },
  { key: 'inputTokens', label: translate('observation.fleet-trends.input-tokens') },
  { key: 'outputTokens', label: translate('observation.fleet-trends.output-tokens') },
  { key: 'totalCost', label: translate('observation.fleet-trends.total-cost'), format: ((...values: Parameters<typeof money> extends [unknown, ...infer Rest] ? Rest : never) => money(localeTag, ...values)) },
  { key: 'cacheHitRate', label: translate('observation.fleet-trends.cache-hit-rate'), format: ((...values: Parameters<typeof percent> extends [unknown, ...infer Rest] ? Rest : never) => percent(localeTag, ...values)) },
  { key: 'cacheSavedUsd', label: translate('observation.fleet-trends.cache-cost-savings'), format: ((...values: Parameters<typeof money> extends [unknown, ...infer Rest] ? Rest : never) => money(localeTag, ...values)) },
]);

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
      <h2 className="mb-2 font-semibold">{translate('observation.fleet-trends.system-metrics')}</h2>
      {trends.kpi.current.traces === 0 && <p className="mb-3 text-sm text-foreground-muted">{translate('observation.fleet-trends.no-traces-in-the-selected-period')}</p>}
      {trends.pricingMissingModels.length > 0 && (
        <p className="mb-3 break-words text-sm text-foreground-muted">{translate('observation.fleet-trends.pricing-is-unavailable-for-these-models-cost-estimates')}{trends.pricingMissingModels.join('、')}</p>
      )}
      <dl className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {metrics(translate, localeTag).map(({ key, label, format = ((...values: Parameters<typeof number> extends [unknown, ...infer Rest] ? Rest : never) => number(localeTag, ...values)) }) => (
          <div key={key} className="rounded-md border border-border bg-background-secondary p-4">
            <dt className="text-sm text-foreground-muted">{label}</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">{format(trends.kpi.current[key], trends.currency)}</dd>
            <dd className="text-xs text-foreground-muted">{translate('observation.fleet-trends.previous-equivalent-period')}{" "}{format(trends.kpi.previous[key], trends.currency)}</dd>
          </div>
        ))}
      </dl>
      <h2 className="mb-2 font-semibold">{translate('observation.fleet-trends.system-trends')}</h2>
      <FleetTrendCharts trends={trends} />
      {trends.buckets.length ? (
        <div className="overflow-auto rounded-md border border-border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-background-secondary text-foreground-muted">
              <tr>
                {[translate('observation.fleet-trends.period'), translate('observation.fleet-trends.trace-count'), translate('observation.fleet-trends.success'), translate('observation.fleet-trends.failed'), translate('observation.fleet-trends.error-rate'), translate('observation.fleet-trends.p50-latency'), translate('observation.fleet-trends.p95-latency'), translate('observation.fleet-trends.p99-latency'), 'Token', translate('observation.fleet-trends.cost')].map(label =>
                  <th key={label} scope="col" className="p-3">{label}</th>,
                )}
              </tr>
            </thead>
            <tbody>
              {trends.buckets.map(bucket => (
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
        </div>
      ) : <p className="text-sm text-foreground-muted">{translate('observation.fleet-trends.trends-are-not-available')}</p>}
    </>
  );
}

export function FleetTrends({ projectId }: { projectId: string }) {
  const { t: translate } = useI18n();
  const [window, setWindow] = useState<FleetWindow>('1w');
  const [tab, setTab] = useState<'trends' | FleetTab>('trends');
  const [result, setResult] = useState<{ data: TrendResponse } | { error: unknown }>();
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (tab !== 'trends') return;
    const request = new AbortController();
    void api.trends(projectId, window, request.signal).then(
      data => { if (!request.signal.aborted) setResult({ data }); },
      error => { if (!request.signal.aborted) setResult({ error }); },
    );
    return () => request.abort();
  }, [projectId, window, refresh, tab]);

  return (
    <>
      <PageHeader title={translate('observation.fleet-trends.observability-dashboard')} actions={
        <Button variant="outline" size="sm" onClick={() => { setResult(undefined); setRefresh(value => value + 1); }}>{translate('observation.fleet-trends.refresh')}</Button>
      } />
      <label className="mb-4 flex items-center gap-2 text-sm">{translate('observation.fleet-trends.time-range')}
        <select className="rounded-md border border-border bg-background px-2 py-1.5" value={window} onChange={event => {
          setResult(undefined);
          setWindow(event.target.value as FleetWindow);
        }}>
          <option value="1d">{translate('observation.fleet-trends.last-24-hours')}</option><option value="1w">{translate('observation.fleet-trends.last-7-days')}</option><option value="1m">{translate('observation.fleet-trends.last-30-days')}</option>
        </select>
      </label>
      <div className="mb-4 flex flex-wrap gap-2" aria-label={translate('observation.fleet-trends.dashboard-section')}>
        {tabs(translate).map(({ key, label }) => <Button key={key} type="button" size="sm" variant={key === tab ? 'default' : 'outline'}
          aria-pressed={key === tab} onClick={() => { if (key !== tab) { setResult(undefined); setTab(key); } }}>{label}</Button>)}
      </div>
      {tab !== 'trends' ? <FleetDrilldown key={JSON.stringify([tab, window, refresh])} tab={tab} projectId={projectId} window={window} /> : <>
      {!result && <p role="status" className="text-sm text-foreground-muted">{translate('observation.fleet-trends.reading-system-trends')}</p>}
      {result && 'error' in result && <div role="alert" className="space-y-2 rounded-md border border-border p-4">
        <p className="break-words text-sm text-error">{errorMessage(result.error)}</p>
        {result.error instanceof ApiRequestError && result.error.status === 401 &&
          <Link href="/login" className="text-sm text-primary hover:underline">{translate('observation.fleet-trends.connect-to-project')}</Link>}
      </div>}
      {result && 'data' in result && <TrendMetrics trends={result.data} />}
      </>}
    </>
  );
}

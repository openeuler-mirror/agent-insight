'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import type { FleetWindow } from '@/lib/api/agent-overview';
import { createFleetDrilldown, type FleetAgent, type FleetBreakdowns, type FleetReliability } from '@/lib/api/fleet-drilldown';
import { errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import { ObservationMetricChart, type ObservationChartSeries } from './ObservationMetricChart';
import { FleetCollaborationNetwork } from './FleetCollaborationNetwork';

const api = createFleetDrilldown();
const count = (localeTag: string, value: number | null) => value === null ? '—' : value.toLocaleString(localeTag, { maximumFractionDigits: 3 });
const pct = (localeTag: string, value: number) => count(localeTag, value) + '%';
export type FleetTab = 'reliability' | 'performance' | 'model' | 'tool' | 'agent' | 'orchestration';

function FleetChart<Row>({ title, rows, label, series, ceiling, format }: {
  title: string;
  rows: readonly Row[];
  label: (row: Row) => string;
  series: readonly (ObservationChartSeries & { key: keyof Row & string })[];
  ceiling?: number;
  format?: (value: number) => string;
}) {
  const points = rows.map((row, at) => ({
    at,
    label: label(row),
    values: Object.fromEntries(series.map(({ key }) => [key, typeof row[key] === 'number' ? row[key] : null])),
  }));
  return <ObservationMetricChart title={title} points={points} series={series} ceiling={ceiling} format={format} />;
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

function MetricsTable({ title, headers, rows }: { title: string; headers: string[]; rows: ReactNode[][] }) {
  const { t: translate } = useI18n();
  return <section className="min-w-0 space-y-2">
    <h2 className="font-medium">{title}</h2>
    {!rows.length ? <p className="text-sm text-foreground-muted">{translate('observation.fleet-drilldown.data-not-available')}</p> :
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="bg-background-secondary"><tr>{headers.map(header => <th key={header} className="p-2">{header}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={index} className="border-t border-border">
            {row.map((cell, i) => <td key={i} className="p-2">{cell}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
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
    `/fault?${new URLSearchParams(Object.entries(params))}`}>{label || run.taskId || run.executionId}</Link>;
}

function SlowRuns({ runs }: { runs: FleetAgent['slowTraces'] }) {
  const { t: translate, localeTag } = useI18n();
  return <MetricsTable title={translate('observation.fleet-drilldown.slow-traces')} headers={[translate('observation.fleet-drilldown.tasks'), translate('observation.fleet-drilldown.duration-s'), translate('observation.fleet-drilldown.average-model-latency-ms'), translate('observation.fleet-drilldown.status')]}
    rows={runs.map(row => [runLink(row, row.query), count(localeTag, row.latency), count(localeTag, row.avgLlmMs), row.ok ? translate('observation.fleet-drilldown.success') : translate('observation.fleet-drilldown.failed')])} />;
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
      <h2 id={title} className="min-w-0 break-all font-semibold">{name}{" "}{translate('observation.fleet-drilldown.agent-details')}</h2>
      <div className="flex shrink-0 gap-2">
        <Button variant="outline" size="sm" asChild><Link href={`/trace?${traceFilters}`}>{translate('observation.fleet-drilldown.view-trace')}</Link></Button>
        <Button type="button" variant="outline" size="sm" onClick={() => dialog.current?.close()}>{translate('observation.fleet-drilldown.close')}</Button>
      </div>
    </header>
    <section className="space-y-4 p-4">
    {platform && <p className="text-xs text-foreground-muted">{translate('observation.fleet-drilldown.combined-agent-details')}</p>}
    <Report error={error} loading={!data} />
    {data && (data.found ? <>
      <p className="text-sm">Trace {count(localeTag, data.stats.traces)}{" "}{translate('observation.fleet-drilldown.success-rate')}{" "}{pct(localeTag, data.stats.successRate)} · Token {count(localeTag, data.stats.totalTokens)}
        {' · '}{translate('observation.fleet-drilldown.cost')}{" "}{count(localeTag, data.stats.cost)} {data.currency} · P95 {count(localeTag, data.stats.p95Latency)}{" "}{translate('observation.fleet-drilldown.sec')}</p>
      <div className="grid gap-3 md:grid-cols-2">
        <FleetChart title={translate('observation.fleet-drilldown.call')} rows={data.trend} label={row => row.label}
          series={[{ key: 'calls', label: 'Trace', color: 'primary' }]} />
        <FleetChart title={translate('observation.fleet-drilldown.p95-s')} rows={data.trend} label={row => row.label}
          series={[{ key: 'latencyP95', label: 'P95', color: 'warning' }]} />
        <FleetChart title={translate('observation.fleet-drilldown.token-usage')} rows={data.trend} label={row => row.label}
          series={[{ key: 'tokens', label: 'Token', color: 'primary' }]} />
        <FleetChart title={translate('observation.fleet-drilldown.cost') + ' (' + data.currency + ')'} rows={data.trend} label={row => row.label}
          series={[{ key: 'cost', label: translate('observation.fleet-drilldown.cost'), color: 'warning' }]} />
        <FleetChart title={translate('observation.fleet-drilldown.agent-trends')} rows={data.trend} label={row => row.label} series={[
          { key: 'avgTools', label: translate('observation.fleet-drilldown.average-tools'), color: 'primary' },
          { key: 'avgModels', label: translate('observation.fleet-drilldown.average-models'), color: 'success' },
          { key: 'avgSteps', label: translate('observation.fleet-drilldown.average-steps'), color: 'warning' },
        ]} />
      </div>
      <MetricsTable title={translate('observation.fleet-drilldown.agent-trends')} headers={[translate('observation.fleet-drilldown.period'), translate('observation.fleet-drilldown.call'), 'Token', translate('observation.fleet-drilldown.p95-s'), translate('observation.fleet-drilldown.cost'), translate('observation.fleet-drilldown.average-tools'), translate('observation.fleet-drilldown.average-models'), translate('observation.fleet-drilldown.average-steps')]}
        rows={data.trend.map(row => [row.label, row.calls, row.tokens, count(localeTag, row.latencyP95), count(localeTag, row.cost), count(localeTag, row.avgTools), count(localeTag, row.avgModels), count(localeTag, row.avgSteps)])} />
      <MetricsTable title={translate('observation.fleet-drilldown.common-models')} headers={[translate('observation.fleet-drilldown.model'), translate('observation.fleet-drilldown.call'), 'Token']} rows={data.topModels.map(row => [row.model, row.calls, row.tokens])} />
      <MetricsTable title={translate('observation.fleet-drilldown.use-of-tools')} headers={[translate('observation.fleet-drilldown.tool'), translate('observation.fleet-drilldown.call'), translate('observation.fleet-drilldown.error')]} rows={data.toolMix.map(row => [row.tool, row.calls, row.errN])} />
      <MetricsTable title={translate('observation.fleet-drilldown.failure-details')} headers={[translate('observation.fleet-drilldown.type'), translate('observation.fleet-drilldown.number')]} rows={[...data.errTypes.tool, ...data.errTypes.judge].map(row => [row.label, row.count])} />
      <SlowRuns runs={data.slowTraces} />
    </> : <p className="text-sm text-foreground-muted">{translate('observation.fleet-drilldown.no-execution-data-for-this-agent-in-the')}</p>)}
    </section>
  </dialog>;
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
    </div> : <p className="grid min-h-40 place-items-center text-center text-sm text-foreground-muted">{t('observation.fleet-drilldown.no-ras-faults')}</p>}
  </section>;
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
      <div className="flex flex-wrap gap-3 text-sm">
        <label>{translate('observation.fleet-drilldown.platform')}{" "}<select className="rounded-md border border-input bg-background p-1" value={platform} onChange={event => setPlatform(event.target.value)}>
          <option value="">{translate('observation.fleet-drilldown.all')}</option>{[...new Set([platform, ...data.filters.platforms])].filter(Boolean).map(value => <option value={value} key={value}>{value}</option>)}
        </select></label>
        <label>Agent <select className="rounded-md border border-input bg-background p-1" value={agent} onChange={event => setAgent(event.target.value)}>
          <option value="">{translate('observation.fleet-drilldown.all')}</option>{[...new Set([agent, ...data.filters.agents])].filter(Boolean).map(value => <option value={value} key={value}>{value}</option>)}
        </select></label>
      </div>
      {!loading && error === undefined && <>
        <p className="text-sm">Trace {data.kpi.totalTraces}{" "}{translate('observation.fleet-drilldown.anomalies')}{" "}{data.kpi.faultTraces}{" "}{translate('observation.fleet-drilldown.anomaly-rate')}{" "}{pct(localeTag, data.kpi.faultRate)}
          {' · '}{translate('observation.fleet-drilldown.recovered')}{" "}{data.kpi.recoveredTraces}{" "}{translate('observation.fleet-drilldown.recovery-rate')}{" "}{pct(localeTag, data.kpi.recoveryRate)}{" "}{translate('observation.fleet-drilldown.not-recovered')}{" "}{data.kpi.unrecoveredTraces}</p>
        <div className="grid gap-3 lg:grid-cols-2">
          <FleetChart title={translate('observation.fleet-drilldown.anomaly-trend')} rows={data.trend} label={row => row.label} series={[
            { key: 'faults', label: translate('observation.fleet-drilldown.anomalies-2'), color: 'error' },
            { key: 'recovered', label: translate('observation.fleet-drilldown.recovered'), color: 'success' },
          ]} />
          <RecoveryShare recoveredTraces={data.kpi.recoveredTraces} unrecoveredTraces={data.kpi.unrecoveredTraces} />
        </div>
        <MetricsTable title={translate('observation.fleet-drilldown.anomaly-trend')} headers={[translate('observation.fleet-drilldown.period'), translate('observation.fleet-drilldown.anomalies-2'), translate('observation.fleet-drilldown.recovered')]} rows={data.trend.map(row => [row.label, row.faults, row.recovered])} />
        <MetricsTable title={translate('observation.fleet-drilldown.severity')} headers={[translate('observation.fleet-drilldown.level'), translate('observation.fleet-drilldown.anomalies-2')]} rows={data.severity.map(row => [row.label, row.count])} />
        <MetricsTable title={translate('observation.fleet-drilldown.fault-mode')} headers={[translate('observation.fleet-drilldown.mode'), translate('observation.fleet-drilldown.total'), translate('observation.fleet-drilldown.recovered'), translate('observation.fleet-drilldown.not-recovered-2')]}
          rows={data.modes.map(row => [row.kind, row.total, row.recovered, row.unrecovered])} />
        <MetricsTable title={translate('observation.fleet-drilldown.agent-reliability')} headers={['Agent',
          translate('observation.fleet-drilldown.platform'), 'Trace', translate('observation.fleet-drilldown.anomalies-2'),
          translate('observation.fleet-drilldown.anomaly-rate-2'), translate('observation.fleet-drilldown.recovery-rate-2'),
          translate('tracePage.columnActions')]}
          rows={data.agents.map(row => [row.name, row.platform, row.traces, row.faults, pct(localeTag, row.faultRate),
            row.faults ? pct(localeTag, row.recoveryRate) : '—',
            <Button type="button" variant="ghost" size="sm" aria-label={row.name + ' ' + translate('observation.fleet-drilldown.view-agent')}
              onClick={() => selectAgent(row.name, row.platform)}>{translate('observation.fleet-drilldown.view-agent')}</Button>,
          ])} />
        <MetricsTable title={translate('observation.fleet-drilldown.execution-failures')} headers={['Agent', 'Trace', translate('observation.fleet-drilldown.failed'), translate('observation.fleet-drilldown.error-rate')]}
          rows={data.failureSupplement.failAgents.map(row => [row.name, row.total, row.fail, pct(localeTag, row.errorRate)])} />
        <MetricsTable title={translate('observation.fleet-drilldown.failure-details')} headers={[translate('observation.fleet-drilldown.type'), translate('observation.fleet-drilldown.number')]}
          rows={[...data.failureSupplement.errTypes.tool, ...data.failureSupplement.errTypes.judge].map(row => [row.label, row.count])} />
        <MetricsTable title={translate('observation.fleet-drilldown.recent-anomalous-traces')} headers={[translate('observation.fleet-drilldown.tasks'), 'Agent', translate('observation.fleet-drilldown.platform'), translate('observation.fleet-drilldown.mode'), translate('observation.fleet-drilldown.recovery-status'), translate('observation.fleet-drilldown.timestamp')]}
          rows={data.recentFaultTraces.map(row => [
            runLink(row), row.agent, row.platform, row.faultMode, row.recoveryStatus === 'recovered' ? translate('observation.fleet-drilldown.recovered') : translate('observation.fleet-drilldown.not-recovered-2'),
            new Date(row.ts).toLocaleString(localeTag),
          ])} />
      </>}
    </>}
  </div>;
}

function BreakdownContent({ tab, data, selectAgent }: { tab: Exclude<FleetTab,'reliability'>; data: FleetBreakdowns; selectAgent: (name: string) => void }) {
  const { t: translate, localeTag } = useI18n();
  const agent = (name: string) => <Button onClick={() => selectAgent(name)} size="sm" variant="outline">{name}</Button>;
  if (tab === 'performance') return <>
    <p className="text-sm">P50 {count(localeTag, data.performance.latP50)}{" "}{translate('observation.fleet-drilldown.seconds-p95')}{" "}{count(localeTag, data.performance.latP95)}{" "}{translate('observation.fleet-drilldown.sec')}</p>
    <div className="grid gap-3 md:grid-cols-2">
      <FleetChart title={translate('observation.fleet-drilldown.latency-distribution')} rows={data.performance.latHist} label={row => row.label}
        series={[{ key: 'count', label: 'Trace', color: 'warning', bar: true }]} />
      <FleetChart title={translate('observation.fleet-drilldown.context-length-distribution')} rows={data.performance.ctxHist} label={row => row.label}
        series={[{ key: 'count', label: 'Trace', color: 'success', bar: true }]} />
    </div>
    <MetricsTable title={translate('observation.fleet-drilldown.latency-distribution')} headers={[translate('observation.fleet-drilldown.latency'), 'Trace']} rows={data.performance.latHist.map(row => [row.label,row.count])} />
    <MetricsTable title={translate('observation.fleet-drilldown.context-length-distribution')} headers={['Token', 'Trace']} rows={data.performance.ctxHist.map(row => [row.label,row.count])} />
    <SlowRuns runs={data.performance.slowTraces} />
  </>;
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
  if (tab === 'tool') return <>
    <div className="grid gap-3 md:grid-cols-2">
      <FleetChart title={translate('observation.fleet-drilldown.tool-call-trends')} rows={data.tool.trend} label={row => row.label}
        series={[{ key: 'calls', label: translate('observation.fleet-drilldown.call'), color: 'primary' }]} />
      <FleetChart title={translate('observation.fleet-drilldown.success-rate-2')} rows={data.tool.trend} label={row => row.label} ceiling={100}
        format={value => pct(localeTag, value)}
        series={[{ key: 'successRate', label: translate('observation.fleet-drilldown.success-rate-2'), color: 'success' }]} />
      <FleetChart title={translate('observation.fleet-drilldown.average-latency-ms')} rows={data.tool.trend} label={row => row.label}
        series={[{ key: 'avgMs', label: translate('observation.fleet-drilldown.average'), color: 'warning' }]} />
      <FleetChart title={translate('observation.fleet-drilldown.top-tools')} rows={ranked(data.tool.rank, row => row.calls)} label={row => row.tool}
        series={[{ key: 'calls', label: translate('observation.fleet-drilldown.call'), color: 'primary', bar: true }]} />
    </div>
    <MetricsTable title={translate('observation.fleet-drilldown.tool-call-trends')} headers={[translate('observation.fleet-drilldown.period'), translate('observation.fleet-drilldown.call'), translate('observation.fleet-drilldown.success-rate-2'), translate('observation.fleet-drilldown.average-latency-ms')]}
      rows={data.tool.trend.map(row => [row.label,row.calls,pct(localeTag, row.successRate),count(localeTag, row.avgMs)])} />
    <MetricsTable title={translate('observation.fleet-drilldown.top-tools')} headers={[translate('observation.fleet-drilldown.tool'), translate('observation.fleet-drilldown.call'), translate('observation.fleet-drilldown.valid-sample'), translate('observation.fleet-drilldown.success-rate-2'), translate('observation.fleet-drilldown.avg-latency'), 'P50', 'P95', 'P99']}
      rows={data.tool.rank.map(row => [row.tool,row.calls,row.coveredN,pct(localeTag, row.successRate),count(localeTag, row.avgMs),count(localeTag, row.p50Ms),count(localeTag, row.p95Ms),count(localeTag, row.p99Ms)])} />
  </>;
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
    <MetricsTable title={translate('observation.fleet-drilldown.agent-calls')} headers={['Agent', 'Trace']} rows={data.agent.callRank.map(row => [agent(row.name),row.traces])} />
    <MetricsTable title={translate('observation.fleet-drilldown.token-usage')} headers={['Agent', 'Token']} rows={data.agent.tokenRank.map(row => [agent(row.name),row.tokens])} />
    <MetricsTable title={translate('observation.fleet-drilldown.tokens-per-call')} headers={['Agent', 'Trace', translate('observation.fleet-drilldown.average-tokens')]}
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
    <MetricsTable title={translate('observation.fleet-drilldown.collaborative-nodes')} headers={['Agent', translate('observation.fleet-drilldown.connection')]} rows={data.orchestration.collab.nodes.map(row => [agent(row.id),row.degree])} />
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

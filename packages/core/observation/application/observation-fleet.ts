import type { AgentSummary, FleetAgent, FleetBreakdowns, FleetMetrics, FleetReliability, FleetTrends, FleetWindow, ObservationDashboard, ObservedExecution } from '../interfaces/observation-browser-service';

export const hour = 3600_000;
export const day = 24 * hour;
export const windowTime: Record<FleetWindow, number> = { '1d': day, '1w': 7 * day, '1m': 30 * day };
const success = (row: ObservedExecution) => row.traceStatus === 'success';
const failed = (row: ObservedExecution) => ['failed', 'interrupted', 'timed_out'].includes(row.traceStatus);
const unique = <T>(items: readonly T[]) => [...new Set(items)];
const sum = (items: readonly ObservedExecution[], key: keyof ObservedExecution) =>
  items.reduce((total, row) => total + (typeof row[key] === 'number' ? row[key] : 0), 0);
const rate = (count: number, total: number) => total ? count / total : 0;
const percentage = (count: number, total: number) => 100 * rate(count, total);
const average = (values: readonly number[]) => values.length ? values.reduce((total, n) => total + n, 0) / values.length : 0;
const latencyValues = (rows: readonly ObservedExecution[]) => rows.flatMap(row => row.latencyMs === undefined ? [] : [row.latencyMs]);
export function percentile(values: readonly number[], part: number): number {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.max(0, Math.ceil(part * ordered.length) - 1)] ?? 0;
}
function groups(items: readonly ObservedExecution[], label: (row: ObservedExecution) => string | undefined) {
  const result = new Map<string, ObservedExecution[]>();
  for (const row of items) {
    const key = label(row);
    if (!key) continue;
    const current = result.get(key) ?? [];
    current.push(row);
    result.set(key, current);
  }
  return [...result].sort(([left], [right]) => left.localeCompare(right));
}
function startsWithin(rows: readonly ObservedExecution[], from: number, to: number) {
  return rows.filter(row => {
    const ts = Date.parse(row.timestamp);
    return ts >= from && ts < to;
  });
}
function dayLabel(ts: number) { return new Date(ts).toISOString().slice(0, 10); }
function windowBins(rows: readonly ObservedExecution[], now: number, step: number, count: number) {
  const end = Math.floor(now / step) * step + step;
  return Array.from({ length: count }, (_, index) => {
    const time = end - (count - index) * step;
    const ts = new Date(time).toISOString();
    return { ts, label: step === hour ? ts.slice(11, 16) : dayLabel(time), rows: startsWithin(rows, time, time + step) };
  });
}
function currentRows(rows: readonly ObservedExecution[], now: number, window: FleetWindow) {
  return startsWithin(rows, now - windowTime[window], now + 1);
}
function fleetBins(current: readonly ObservedExecution[], now: number, window: FleetWindow) {
  const step = window === '1d' ? hour : day;
  // The inclusive rolling window spans both the first and last calendar buckets.
  return windowBins(current, now, step, windowTime[window] / step + 1);
}
const models = (rows: readonly ObservedExecution[]) => groups(rows, row => row.model);
const agents = (rows: readonly ObservedExecution[]) => groups(rows, row => row.agentName);

type MeasuredTool = NonNullable<ObservedExecution['toolCalls']>[number];
type MeasuredModel = NonNullable<ObservedExecution['modelCalls']>[number] & { calls: number };
function toolGroups(rows: readonly ObservedExecution[]) {
  const calls = new Map<string, MeasuredTool[]>();
  for (const row of rows) for (const call of row.toolCalls ?? []) {
    const entries = calls.get(call.name) ?? [];
    entries.push(call);
    calls.set(call.name, entries);
  }
  return [...calls].sort(([a], [b]) => a.localeCompare(b));
}
function modelGroups(rows: readonly ObservedExecution[]) {
  const calls = new Map<string, MeasuredModel[]>();
  for (const row of rows) {
    const observed = row.modelCalls?.length ? row.modelCalls.map(call => ({ ...call, calls: 1 }))
      : row.model && row.llmCalls ? [{ name: row.model, calls: row.llmCalls, inputTokens: row.inputTokens, outputTokens: row.outputTokens, cost: row.cost }] : [];
    for (const call of observed) {
      const entries = calls.get(call.name) ?? [];
      entries.push(call);
      calls.set(call.name, entries);
    }
  }
  return [...calls].sort(([a], [b]) => a.localeCompare(b));
}
const measuredTimes = <T extends { durationMs?: number }>(entries: readonly T[]) => entries.flatMap(entry => entry.durationMs === undefined ? [] : [entry.durationMs]);
const modelTotal = (items: readonly MeasuredModel[], field: 'calls' | 'inputTokens' | 'outputTokens' | 'cost') =>
  items.reduce((value, item) => value + (item[field] ?? 0), 0);

function metrics(rows: readonly ObservedExecution[]): FleetMetrics {
  const modelGroups = models(rows);
  const agentGroups = agents(rows);
  const toolCalls = sum(rows, 'toolCallCount');
  return {
    traces: rows.length,
    successRate: percentage(rows.filter(success).length, rows.length),
    p95Latency: percentile(latencyValues(rows), .95),
    activeAgents: agentGroups.length,
    activeModels: unique([...modelGroups.map(([name]) => name), ...modelGroupsFromSpans(rows)]).length,
    toolCalls,
    toolErrorRate: percentage(sum(rows, 'toolCallErrorCount'), toolCalls),
    llmCalls: sum(rows, 'llmCalls'),
    totalTokens: sum(rows, 'tokens'),
    inputTokens: sum(rows, 'inputTokens'),
    outputTokens: sum(rows, 'outputTokens'),
    totalCost: sum(rows, 'cost'),
    cacheHitRate: 0,
    cacheSavedUsd: 0,
  };
}
const modelGroupsFromSpans = (rows: readonly ObservedExecution[]) => rows.flatMap(row => row.modelCalls?.map(call => call.name) ?? []);

function slowTraces(rows: readonly ObservedExecution[]) {
  return [...rows].sort((left, right) => (right.latencyMs ?? 0) - (left.latencyMs ?? 0)).slice(0, 6).map(row => ({
    taskId: row.taskId ?? row.executionId, traceId: row.traceId, executionId: row.executionId, query: row.input ?? '',
    latency: (row.latencyMs ?? 0) / 1000, avgLlmMs: row.modelTimeMs !== undefined && row.llmCalls ? row.modelTimeMs / row.llmCalls : null, ok: success(row),
  }));
}

const agentId = (row: ObservedExecution) => Buffer.from(JSON.stringify([row.agentName, row.platform, row.ownership, row.isSubagent])).toString('base64url');
export function groupAgentRecords(rows: readonly ObservedExecution[]) {
  return groups(rows, row => row.agentName && agentId(row));
}
export function buildAgents(rows: readonly ObservedExecution[], now: number): readonly AgentSummary[] {
  const start = Math.floor(now / day) * day;
  return groupAgentRecords(rows).map(([id, records]) => {
    const first = records[0];
    return {
      id, name: first.agentName ?? '', platform: first.platform ?? 'unknown', agentType: first.isSubagent ? 'subagent' : 'main',
      agentOwnership: first.ownership, traceCount: new Set(records.flatMap(row => row.traceId ? [row.traceId] : [])).size,
      todayCalls: startsWithin(records, start, now + 1).length,
      lastExecutedAt: [...records].sort((left, right) => right.timestamp.localeCompare(left.timestamp))[0].timestamp,
    };
  });
}

export function buildDashboard(rows: readonly ObservedExecution[], now: number, availablePlatforms: string[]): ObservationDashboard {
  const start = Math.floor(now / day) * day;
  const today = startsWithin(rows, start, now + 1);
  const recentHour = startsWithin(rows, now - hour, now + 1);
  const todayMetrics = metrics(today);
  const mostRecent = [...rows].sort((left, right) => right.timestamp.localeCompare(left.timestamp)).slice(0, 10);
  const link = (row: ObservedExecution) => row.traceId ? '/trace/' + encodeURIComponent(row.traceId) : '/fault?executionId=' + encodeURIComponent(row.executionId);
  return {
    health: {
      totalAgents: agents(rows).length, onlineAgents: agents(recentHour).length, todayCalls: today.length,
      yesterdayCalls: startsWithin(rows, start - day, start).length, successRate1h: recentHour.length ? metrics(recentHour).successRate : null,
      p95Latency: todayMetrics.p95Latency, avgLatency: average(latencyValues(today)), todayCost: todayMetrics.totalCost,
    },
    trend: windowBins(rows, now, day, 7).map(bucket => ({
      day: bucket.label, calls: bucket.rows.length, success: bucket.rows.filter(success).length,
    })),
    agents: agents(rows).map(([name, records]) => {
      const observed = metrics(records);
      const status = records.some(row => row.traceStatus === 'running') ? 'running' : records.some(failed) ? 'error' : 'idle';
      return { name, platform: records[0].platform ?? 'unknown', status, calls: observed.traces,
        successRate: observed.successRate, p95ms: observed.p95Latency };
    }),
    alerts: mostRecent.filter(failed).map((row, id) => ({
      id, level: 'error', agent: row.agentName ?? '', desc: row.input ?? row.executionId, href: link(row), cta: 'Trace',
    })),
    recent: mostRecent.map(row => ({ icon: failed(row) ? '⚠' : '✓', text: row.input ?? row.executionId, time: row.timestamp, href: link(row) })),
    availablePlatforms,
  };
}

function concurrency(intervals: readonly { start: number; end: number }[], from: number, to: number) {
  if (!intervals.length) return { concurrencyPeak: null, concurrencyAvg: null };
  const events: { at: number; change: number }[] = [];
  let covered = 0;
  for (const interval of intervals) {
    const start = Math.max(from, interval.start);
    const end = Math.min(to, interval.end);
    if (end <= start) continue;
    covered += end - start;
    events.push({ at: start, change: 1 }, { at: end, change: -1 });
  }
  events.sort((left, right) => left.at - right.at || left.change - right.change);
  let running = 0;
  let peak = 0;
  for (const { change } of events) {
    running += change;
    peak = Math.max(peak, running);
  }
  return { concurrencyPeak: peak, concurrencyAvg: covered / (to - from) };
}

export function buildTrends(rows: readonly ObservedExecution[], now: number, window: FleetWindow): FleetTrends {
  const duration = windowTime[window];
  const step = window === '1d' ? hour : day;
  const current = currentRows(rows, now, window);
  const display = (rows: readonly ObservedExecution[]) => {
    const values = metrics(rows);
    return { ...values, p95Latency: values.p95Latency / 1000 };
  };
  const intervals = rows.flatMap(row => {
    if (row.isSubagent || row.latencyMs === undefined || row.latencyMs <= 0 || !Number.isFinite(row.latencyMs)) return [];
    const timestamp = Date.parse(row.timestamp);
    const start = Math.max(timestamp, now - duration);
    const end = Math.min(timestamp + row.latencyMs, now + 1);
    return end > start ? [{ start, end }] : [];
  });
  const secondsAt = (values: readonly number[], p: number) => values.length ? percentile(values, p) / 1000 : null;
  return {
    window, granularity: window === '1d' ? 'hour' : 'day', currency: 'USD', pricingMissingModels: [], errorThreshold: 5,
    kpi: { current: display(current), previous: display(startsWithin(rows, now - 2 * duration, now - duration)) },
    buckets: fleetBins(current, now, window).map(({ ts, label, rows }) => {
      const observed = metrics(rows);
      const latencies = latencyValues(rows);
      const modelTimes = rows.flatMap(row => row.modelTimeMs === undefined ? [] : [row.modelTimeMs]);
      const overheadTimes = rows.flatMap(row => row.modelTimeMs === undefined || row.toolTimeMs === undefined || row.latencyMs === undefined
        ? [] : [Math.max(0, row.latencyMs - row.modelTimeMs - row.toolTimeMs)]);
      const start = Date.parse(ts);
      return { ts, label, traces: observed.traces, success: rows.filter(success).length, fail: rows.filter(failed).length,
        errorRate: percentage(rows.filter(failed).length, rows.length), latencyP50: percentile(latencies, .5) / 1000,
        latencyP95: observed.p95Latency / 1000, latencyP99: percentile(latencies, .99) / 1000,
        inputTokens: observed.inputTokens, outputTokens: observed.outputTokens, totalTokens: observed.totalTokens, cost: observed.totalCost,
        avgTokens: rate(observed.totalTokens, rows.length), avgCost: rate(observed.totalCost, rows.length),
        modelTimeP50: secondsAt(modelTimes, .5), modelTimeP95: secondsAt(modelTimes, .95), modelTimeP99: secondsAt(modelTimes, .99),
        overheadP50: secondsAt(overheadTimes, .5), overheadP95: secondsAt(overheadTimes, .95), overheadP99: secondsAt(overheadTimes, .99),
        ...concurrency(intervals, start, start + step) };
    }),
  };
}

type Dispatch = readonly [from: string, to: string];

export function aggregateFleetCollaboration(traces: readonly (readonly Dispatch[])[], truncated: boolean): FleetBreakdowns['orchestration']['collab'] {
  const degrees = new Map<string, number>();
  const routes = new Map<string, { from: string; to: string; weight: number }>();
  let traceCount = 0;
  for (const trace of traces) {
    if (trace.length) traceCount++;
    for (const [from, to] of trace) {
      const key = JSON.stringify([from, to]);
      const route = routes.get(key) ?? { from, to, weight: 0 };
      route.weight++;
      routes.set(key, route);
      degrees.set(from, (degrees.get(from) ?? 0) + 1);
      degrees.set(to, (degrees.get(to) ?? 0) + 1);
    }
  }
  const ranked = [...degrees].sort(([left, a], [right, b]) => b - a || left.localeCompare(right));
  const nodes = ranked.slice(0, 40).map(([id, degree]) => ({ id, degree }));
  const visible = new Set(nodes.map(node => node.id));
  return {
    nodes, edges: [...routes.values()].filter(edge => visible.has(edge.from) && visible.has(edge.to))
      .sort((left, right) => right.weight - left.weight),
    traceCount, truncated: truncated || ranked.length > nodes.length,
  };
}

export function buildBreakdowns(
  allRows: readonly ObservedExecution[], now: number, window: FleetWindow,
  collab: FleetBreakdowns['orchestration']['collab'] = aggregateFleetCollaboration([], false),
): FleetBreakdowns {
  const rows = currentRows(allRows, now, window);
  const buckets = fleetBins(rows, now, window);
  const modelRows = modelGroups(rows);
  const agentRows = agents(rows);
  const latencies = latencyValues(rows);
  const tools = toolGroups(rows);
  const skills = unique(rows.flatMap(row => row.skills ?? []));
  return {
    performance: {
      latHist: [{ label: '<1s', count: latencies.filter(ms => ms < 1000).length }, { label: '1s+', count: latencies.filter(ms => ms >= 1000).length }],
      latP50: percentile(latencies, .5) / 1000, latP95: percentile(latencies, .95) / 1000,
      ctxHist: [{ label: '<1000', count: rows.filter(row => row.inputTokens !== undefined && row.inputTokens < 1000).length },
        { label: '1000+', count: rows.filter(row => (row.inputTokens ?? 0) >= 1000).length }],
      slowTraces: slowTraces(rows),
    },
    model: {
      callRank: modelRows.map(([model, items]) => ({ model, calls: modelTotal(items, 'calls') })),
      tokenComp: modelRows.map(([model, items]) => ({ model, input: modelTotal(items, 'inputTokens'), output: modelTotal(items, 'outputTokens') })),
      costRank: modelRows.filter(([,items]) => items.some(item => item.cost !== undefined)).map(([model, items]) => ({ model, cost: modelTotal(items, 'cost') })),
      latRank: modelRows.map(([model, items]) => {
        const values = measuredTimes(items);
        return { model, calls: modelTotal(items, 'calls'), coveredN: values.length, avgMs: values.length ? average(values) : null,
          p50Ms: values.length ? percentile(values, .5) : null, p95Ms: values.length ? percentile(values, .95) : null,
          p99Ms: values.length ? percentile(values, .99) : null };
      }),
      box: modelRows.filter(([,items]) => measuredTimes(items).length).map(([model, items]) => {
        const values = measuredTimes(items);
        return { model, p10: percentile(values, .1), p25: percentile(values, .25), p50: percentile(values, .5),
          p75: percentile(values, .75), p90: percentile(values, .9) };
      }),
      trend: buckets.map(({ label, rows }) => {
        const items = modelGroups(rows).flatMap(([, calls]) => calls);
        const values = measuredTimes(items);
        const millis = values.reduce((total, value) => total + value, 0);
        return { label, avgMs: values.length ? average(values) : null, tokPerSec: millis ? sum(rows, 'tokens') * 1000 / millis : null };
      }),
      pricingMissingModels: modelRows.filter(([,items]) => items.some(item => item.cost === undefined)).map(([name]) => name),
    },
    tool: {
      trend: buckets.map(({ label, rows }) => {
        const values = measuredTimes(toolGroups(rows).flatMap(([,calls]) => calls));
        const calls = sum(rows, 'toolCallCount');
        return { label, calls, successRate: calls ? 100 - metrics(rows).toolErrorRate : 0, avgMs: values.length ? average(values) : null };
      }),
      rank: tools.map(([tool, items]) => {
        const values = measuredTimes(items);
        return { tool, calls: items.length, coveredN: values.length, successRate: percentage(items.filter(call => !call.failed).length, items.length),
          avgMs: values.length ? average(values) : null, p50Ms: values.length ? percentile(values, .5) : null,
          p95Ms: values.length ? percentile(values, .95) : null, p99Ms: values.length ? percentile(values, .99) : null };
      }),
    },
    agent: {
      trend: buckets.map(({ label, rows }) => ({
        label, avgTools: rate(sum(rows, 'toolCallCount'), rows.length), avgModels: rate(sum(rows, 'llmCalls'), rows.length), avgSteps: null,
      })),
      tokenRank: agentRows.map(([name, rows]) => ({ name, tokens: sum(rows, 'tokens') })),
      callRank: agentRows.map(([name, rows]) => ({ name, traces: rows.length })),
      unitTokenRank: agentRows.map(([name, rows]) => ({ name, traces: rows.length, avgTokens: rate(sum(rows, 'tokens'), rows.length) })),
      skillRank: skills.map(skill => ({ skill, calls: rows.filter(row => row.skills?.includes(skill)).length })),
    },
    orchestration: {
      complexityHist: [{ label: 'Single agent', count: rows.filter(row => (row.agents?.length ?? 1) < 2).length },
        { label: 'Multiple agents', count: rows.filter(row => (row.agents?.length ?? 1) >= 2).length }],
      collab,
    },
  };
}

export function buildReliability(allRows: readonly ObservedExecution[], now: number, window: FleetWindow, filter: { platform?: string; agent?: string }): FleetReliability {
  const windowRows = currentRows(allRows, now, window);
  const rows = windowRows.filter(row => (!filter.platform || row.platform === filter.platform) && (!filter.agent || row.agentName === filter.agent));
  const faults = rows.filter(row => row.anomaly === 'abnormal');
  const recovered = faults.filter(row => row.faultRecovered === true);
  const faultModes = groups(faults, row => row.faultType);
  const failureGroups = agents(rows.filter(failed));
  const buckets = fleetBins(rows, now, window);
  return {
    filters: { platforms: unique(windowRows.flatMap(row => row.platform ? [row.platform] : [])),
      agents: unique(windowRows.flatMap(row => row.agentName ? [row.agentName] : [])) },
    kpi: { totalTraces: rows.length, faultTraces: faults.length, faultRate: percentage(faults.length, rows.length),
      recoveredTraces: recovered.length, recoveryRate: percentage(recovered.length, faults.length), unrecoveredTraces: faults.length - recovered.length },
    trend: buckets.map(({ label, rows }) => ({
      label, faults: rows.filter(row => row.anomaly === 'abnormal').length,
      recovered: rows.filter(row => row.anomaly === 'abnormal' && row.faultRecovered === true).length,
    })),
    severity: groups(faults, row => row.faultSeverity).map(([label, entries]) => ({ label, count: entries.length })),
    modes: faultModes.map(([kind, entries]) => {
      const recovered = entries.filter(row => row.faultRecovered === true).length;
      return { kind, total: entries.length, recovered, unrecovered: entries.length - recovered };
    }),
    agents: agents(rows).map(([name, records]) => {
      const abnormal = records.filter(row => row.anomaly === 'abnormal');
      return { name, platform: records[0].platform ?? '', traces: records.length, faults: abnormal.length,
        faultRate: percentage(abnormal.length, records.length), recoveryRate: percentage(abnormal.filter(row => row.faultRecovered === true).length, abnormal.length) };
    }),
    failureSupplement: {
      failAgents: failureGroups.map(([name, faults]) => {
        const total = rows.filter(row => row.agentName === name).length;
        return { name, total, fail: faults.length, errorRate: percentage(faults.length, total) };
      }),
      errTypes: { tool: toolGroups(rows).flatMap(([label, entries]) => {
        const count = entries.filter(item => item.failed).length;
        return count ? [{ label, count }] : [];
      }), judge: [] },
    },
    recentFaultTraces: faults.map(row => ({
      executionId: row.executionId, taskId: row.taskId ?? row.executionId, traceId: row.traceId, agent: row.agentName ?? '',
      platform: row.platform ?? '', faultMode: row.faultType ?? '-', recoveryStatus: row.faultRecovered === true ? 'recovered' : 'unrecovered', ts: row.timestamp,
    })),
  };
}

export function buildFleetAgent(allRows: readonly ObservedExecution[], now: number, window: FleetWindow, name: string): FleetAgent {
  const rows = currentRows(allRows, now, window).filter(row => row.agentName === name);
  const { traces, successRate, totalTokens, p95Latency, toolCalls, toolErrorRate, llmCalls, totalCost: cost } = metrics(rows);
  const buckets = fleetBins(rows, now, window);
  return {
    name, found: rows.length > 0, currency: 'USD', stats: { traces, successRate, totalTokens, p95Latency: p95Latency / 1000, cost, toolCalls, toolErrorRate, llmCalls },
    trend: buckets.map(({ label, rows }) => ({ label, calls: rows.length, tokens: sum(rows, 'tokens'), latencyP95: percentile(latencyValues(rows), .95) / 1000,
      cost: sum(rows, 'cost'), avgTools: rows.length ? rate(sum(rows, 'toolCallCount'), rows.length) : null,
      avgModels: rows.length ? rate(sum(rows, 'llmCalls'), rows.length) : null, avgSteps: null })),
    topModels: modelGroups(rows).map(([model, items]) => ({ model, calls: modelTotal(items, 'calls'),
      tokens: modelTotal(items, 'inputTokens') + modelTotal(items, 'outputTokens') })),
    toolMix: toolGroups(rows).map(([tool, calls]) => ({ tool, calls: calls.length, errN: calls.filter(call => call.failed).length })),
    errTypes: { tool: toolGroups(rows).flatMap(([label, entries]) => {
      const count = entries.filter(item => item.failed).length;
      return count ? [{ label, count }] : [];
    }), judge: [] },
    slowTraces: slowTraces(rows),
  };
}

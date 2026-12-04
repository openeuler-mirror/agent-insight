import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationSpan, ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { SkillVersionSummary } from '../interfaces/skill-optimization-service';
import { invalid, skillWorkspaceError } from '../validation/skill-workspace-input';

interface IndexedTraces {
  listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }): Promise<{
    items: readonly ObservationTraceDetail[]; nextCursor?: string;
  }>;
}

const dayMs = 86_400_000;
const traceLimit = 2_000;

function recordedText(...values: unknown[]) {
  return values.find((value): value is string => typeof value === 'string' && value.trim() !== '')?.slice(0, 4000);
}

function numericVersion(value: unknown) {
  const parsed = typeof value === 'string' && /^v?[1-9]\d*$/.test(value) ? Number(value.replace(/^v/, '')) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function runsForTrace(trace: ObservationTraceDetail, skill: string) {
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  const samples = new Map<number | undefined, ObservationSpan>();
  for (const span of trace.spans) {
    const fields = span.attributes;
    const matches = (fields['skill.name'] ?? fields.skillName ?? fields.skill) === skill;
    const associated = Array.isArray(fields.skills) && fields.skills.includes(skill);
    if (!matches && !associated) continue;
    const version = matches ? numericVersion(fields['skill.version'] ?? fields.skillVersion) : undefined;
    if (span === root || !samples.has(version)) samples.set(version, span);
  }
  if (samples.size > 1) samples.delete(undefined);
  return [...samples].map(([version, sample]) => {
    const fields = sample.attributes;
    const started = BigInt(sample.startTimeUnixNano);
    const ended = sample.endTimeUnixNano ? BigInt(sample.endTimeUnixNano) : undefined;
    const runStatus = trace.status === 'running' ? 'pending' as const : trace.status === 'success' ? 'success' as const : 'failed' as const;
    return {
      id: trace.traceId + ':' + (version ?? ''), traceId: trace.traceId, version, runStatus,
      createdAt: new Date(Number(started / 1_000_000n)).toISOString(),
      agent: recordedText(fields['agent.name'], fields.agentName, root?.attributes['agent.name'], root?.attributes.agentName),
      query: recordedText(fields.query, fields.input),
      result: recordedText(fields.output, fields['agent_insight.framework.output']),
      durationMs: ended !== undefined && ended >= started ? Number(ended - started) / 1_000_000 : undefined,
      routingStatus: 'not_applicable' as const, outcomeStatus: 'missing' as const,
    };
  });
}

type RecordedRun = ReturnType<typeof runsForTrace>[number];

function position(run: RecordedRun) { return run.createdAt + '|' + run.id; }

export function createSkillUsage(observation: IndexedTraces) {
  async function scan(context: WorkspaceContext, name: string) {
    const runs: RecordedRun[] = [];
    let cursor = '';
    for (let count = 0; count < traceLimit; count += 50) {
      const page = await observation.listIndexedTraceDetails(context, { cursor, limit: 50, ownReceiptsOnly: true });
      for (const trace of page.items) runs.push(...runsForTrace(trace, name));
      if (!page.nextCursor) return runs.sort((a, b) => position(a) > position(b) ? -1 : position(a) < position(b) ? 1 : 0);
      cursor = page.nextCursor;
    }
    throw skillWorkspaceError('USAGE_SCAN_LIMIT', 'unsupported-operation', 'This Skill history requires a dedicated usage index for the current Trace volume.');
  }

  return {
    async statistics(context: WorkspaceContext, name: string, versions: SkillVersionSummary[]) {
      const runs = await scan(context, name);
      const now = Date.now();
      const today = Math.floor(now / dayMs) * dayMs;
      return { versions: versions.map(version => {
        const executions = runs.filter(run => run.version === version.version && run.createdAt >= version.createdAt);
        const recent = executions.filter(run => Date.parse(run.createdAt) >= now - 7 * dayMs && Date.parse(run.createdAt) <= now);
        const finished = recent.filter(run => run.runStatus !== 'pending');
        const latencies = recent.flatMap(run => run.durationMs === undefined ? [] : [run.durationMs]).sort((a, b) => a - b);
        const trend = Array<number>(14).fill(0);
        for (const run of executions) {
          const index = 13 + Math.floor((Date.parse(run.createdAt) - today) / dayMs);
          if (index >= 0 && index < trend.length) trend[index]++;
        }
        return {
          ...version,
          usage: {
            calls7d: recent.length,
            agents: new Set(recent.flatMap(run => run.agent ? [run.agent] : [])).size,
            successRate: finished.length ? Number((100 * finished.filter(run => run.runStatus === 'success').length / finished.length).toFixed(1)) : null,
            p95Latency: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
          },
          trend,
          executions: executions.filter(run => run.runStatus !== 'pending').slice(0, 30).map(run => ({
            id: run.id, traceId: run.traceId, time: run.createdAt, agent: run.agent,
            status: run.runStatus === 'success' ? 'success' as const : 'failure' as const,
            latency: run.durationMs, input: run.query, output: run.result,
          })),
        };
      }) };
    },
    async logs(context: WorkspaceContext, name: string, versions: SkillVersionSummary[], page: { cursor?: string; limit: number }, version?: number) {
      const cursor = page.cursor && Buffer.from(page.cursor, 'base64url').toString();
      if (page.cursor && (!cursor || Buffer.from(cursor).toString('base64url') !== page.cursor || !cursor.includes('|'))) throw invalid('cursor');
      const versionDates = new Map(versions.map(item => [item.version, item.createdAt]));
      const runs = (await scan(context, name)).filter(run => {
        const created = run.version !== undefined ? versionDates.get(run.version) : undefined;
        return (version === undefined || run.version === version) && (created === undefined || run.createdAt >= created);
      });
      const after = cursor ? runs.filter(run => position(run) < cursor) : runs;
      const items = after.slice(0, page.limit);
      return { items, total: runs.length, nextCursor: after.length > page.limit ? Buffer.from(position(items.at(-1)!)).toString('base64url') : undefined };
    },
  };
}

export type SkillUsageReader = ReturnType<typeof createSkillUsage>;

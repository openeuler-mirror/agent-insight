import { ApplicationError } from '../../common/errors/runtime';
import type { CallContext } from '../../common/context/call-context';
import { registerTransactions } from '../../storage/runtime/operation-host';
import { defineStatement as statement } from '../../storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../storage/interfaces/transactional/session';
import type { UsageEvent, UsageRange, UsageService } from '../usage-service';

type Event = UsageEvent & { projectId: string; principalId: string; occurredAt: string };
type Window = { projectId: string; from: string | null; to: string; feature?: string };
type Group = { key: string; users: string; uses: string };

const add = statement<'write', Event, never>('write', 'usage.record', `
  INSERT INTO platform_usage_events (project_id,principal_id,event_id,feature_key,event_key,occurred_at)
  VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (project_id,principal_id,event_id) DO NOTHING`,
  event => [event.projectId, event.principalId, event.eventId, event.featureKey, event.eventKey, event.occurredAt], { utcParams: [6] },
);
const window = 'FROM platform_usage_events WHERE project_id=$1 AND ($2::timestamptz IS NULL OR occurred_at >= $2) ' +
  'AND occurred_at <= $3 AND ($4::varchar IS NULL OR feature_key=$4)';
const windowValues = (input: Window) => [input.projectId, input.from, input.to, input.feature ?? null];
const totals = statement<'read', Window, Omit<Group, 'key'>>('read', 'usage.totals',
  'SELECT COUNT(DISTINCT principal_id)::varchar AS users, COUNT(*)::varchar AS uses ' + window, windowValues, { utcParams: [2, 3] });
const grouped = (key: string, name: string) => statement<'read', Window, Group>('read', name,
  'SELECT ' + key + ' AS key, COUNT(DISTINCT principal_id)::varchar AS users, COUNT(*)::varchar AS uses ' +
  window + ' GROUP BY 1 ORDER BY 1', windowValues, { utcParams: [2, 3] });
const days = grouped("to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD')", 'usage.days');
const features = grouped('feature_key', 'usage.features');
const behaviors = grouped('event_key', 'usage.behaviors');

export function createStoredUsage(runner: TransactionRunner<CallContext>, isAdmin: (context: CallContext) => boolean,
  { enabled, now = Date.now }: { enabled: boolean; now?: () => number }): UsageService {
  const operations = registerTransactions(runner, 'project', 'foundation.usage');
  const runRecord = operations.transaction('record', async (
    session, _context,
    input: { projectId: string; principalId: string; occurredAt: string; eventId: string; featureKey: string; eventKey: string; }[],
    events: UsageEvent[],
  ) => {
    const { affectedRows: accepted } = await session.executeMany(add, input);
    return { accepted, dropped: events.length - accepted };
  });
  const runSummarize = operations.snapshot('summarize', async (session, _context, range: UsageRange, input: Window) => ({
    range, from: input.from, to: input.to,
    ...await count(session, input),
    features: (await session.query(features, input)).map(row =>
      ({ featureKey: row.key, label: row.key, uses: Number(row.uses), users: Number(row.users) })),
  }));
  const runDescribeFeature = operations.snapshot('describe-feature', async (session, _context, featureKey: string, range: UsageRange, input: Window) => ({
    featureKey, label: featureKey, range,
    ...await count(session, input),
    behaviorBreakdown: (await session.query(behaviors, input)).map(row =>
      ({ eventKey: row.key, label: row.key, count: Number(row.uses) })),
  }));

  function bounds(context: CallContext, range: UsageRange, feature?: string): Window {
    if (!enabled) throw new ApplicationError({
      code: 'USAGE_DISABLED', category: 'not-found', safeMessage: 'Usage statistics are disabled.', retryable: false,
    });
    if (!isAdmin(context)) throw new ApplicationError({
      code: 'USAGE_ADMIN_REQUIRED', category: 'forbidden', safeMessage: 'Usage statistics require administrator access.', retryable: false,
    });
    const clock = now();
    return { projectId: context.projectId, from: range === 'all' ? null : new Date(clock - Number(range) * 86_400_000).toISOString(),
      to: new Date(clock).toISOString(), feature };
  }
  async function count(session: ReadSession, input: Window) {
    const [kpi] = await session.query(totals, input);
    const trend = await session.query(days, input);
    return { kpis: { users: Number(kpi.users), uses: Number(kpi.uses) },
      trend: trend.map(row => ({ date: row.key, uses: Number(row.uses) })) };
  }
  return {
    getAccess: context => ({ enabled, isAdmin: isAdmin(context) }),
    async record(context, events) {
      if (!enabled) return { accepted: 0, dropped: 0 };
      const time = now();
      const input = events.flatMap(event => {
        const at = event.occurredAt ? Date.parse(event.occurredAt) : time;
        return Number.isFinite(at) && at <= time + 60_000 ? [{
          ...event, projectId: context.projectId, principalId: context.principalId, occurredAt: new Date(Math.min(at, time)).toISOString(),
        }] : [];
      }).sort((left, right) => left.eventId.localeCompare(right.eventId));
      return runRecord(context, input, events);
    },
    summarize(context, range) {
      const input = bounds(context, range);
      return runSummarize(context, range, input);
    },
    describeFeature(context, featureKey, range) {
      const input = bounds(context, range, featureKey);
      return runDescribeFeature(context, featureKey, range, input);
    },
  };
}

import { ApplicationError } from '../../common/errors/runtime';
import type { CallContext } from '../../common/context/call-context';
import type { UsageEvent, UsageRange, UsageService } from '../usage-service';

interface StoredEvent extends UsageEvent {
  occurredAt: string;
  principalId: string;
}

function group(events: StoredEvent[], keyOf: (event: StoredEvent) => string) {
  const items = new Map<string, StoredEvent[]>();
  for (const event of events) {
    const key = keyOf(event);
    const rows = items.get(key);
    if (rows) rows.push(event);
    else items.set(key, [event]);
  }
  return items;
}

function counts(events: StoredEvent[]) {
  return {
    kpis: { users: new Set(events.map(item => item.principalId)).size, uses: events.length },
    trend: [...group(events, item => item.occurredAt.slice(0, 10))].sort(([left], [right]) => left.localeCompare(right))
      .map(([date, rows]) => ({ date, uses: rows.length })),
  };
}

export function createUsageMock(isAdmin: (context: CallContext) => boolean, now = Date.now): UsageService {
  const projects = new Map<string, Map<string, StoredEvent>>();
  function window(context: CallContext, range: UsageRange) {
    if (!isAdmin(context)) throw new ApplicationError({
      code: 'USAGE_ADMIN_REQUIRED', category: 'forbidden', safeMessage: 'Usage statistics require administrator access.', retryable: false,
    });
    const time = now();
    const from = range === 'all' ? null : new Date(time - Number(range) * 86_400_000).toISOString();
    const to = new Date(time).toISOString();
    const rows = [...(projects.get(context.projectId)?.values() ?? [])].filter(item =>
      (!from || item.occurredAt >= from) && item.occurredAt <= to);
    return { from, to, rows };
  }
  return {
    getAccess: context => ({ enabled: true, isAdmin: isAdmin(context) }),
    async record(context, events) {
      let rows = projects.get(context.projectId);
      if (!rows) {
        rows = new Map();
        projects.set(context.projectId, rows);
      }
      let accepted = 0;
      const time = now();
      for (const event of events) {
        const key = JSON.stringify([context.principalId, event.eventId]);
        const at = event.occurredAt ? Date.parse(event.occurredAt) : time;
        if (!Number.isFinite(at) || at > time + 60_000 || rows.has(key) || rows.size >= 10_000) continue;
        rows.set(key, { ...event, occurredAt: new Date(Math.min(at, time)).toISOString(), principalId: context.principalId });
        accepted++;
      }
      return { accepted, dropped: events.length - accepted };
    },
    async summarize(context, range) {
      const { from, to, rows } = window(context, range);
      return { range, from, to, ...counts(rows),
        features: [...group(rows, event => event.featureKey)].map(([featureKey, events]) => ({
          featureKey, label: featureKey, uses: events.length, users: new Set(events.map(event => event.principalId)).size,
        })) };
    },
    async describeFeature(context, featureKey, range) {
      const { rows } = window(context, range);
      const events = rows.filter(item => item.featureKey === featureKey);
      return { featureKey, label: featureKey, range, ...counts(events),
        behaviorBreakdown: [...group(events, item => item.eventKey)].map(([eventKey, items]) => ({ eventKey, label: eventKey, count: items.length })) };
    },
  };
}

import type { RasEventInput, RasTaskSummary } from '../interfaces/observation-ras-service';
import type { RasEventWithPayload } from '../interfaces/internal/ras-events';

const rank = new Map([['low', 1], ['medium', 2], ['high', 3], ['critical', 4]]);

export function serializeRasEvent(input: RasEventInput) {
  return JSON.stringify(input, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
  });
}

const parseActions = (value: string | null) => value?.split(',').map(item => item.trim()).filter(Boolean) ?? [];

/** Retain only the fields needed for a Trace row, even across many batches of events. */
export function createRasFaultSummary() {
  let hasFault = false;
  let latestKind: string | undefined;
  let latestTime = -Infinity;
  let maxSeverity: string | null = null;
  let recoveryStarted = false;
  let failure = false;
  let success = false;
  function add({ row, payload }: RasEventWithPayload) {
    if (row.type === 'anomaly') {
      hasFault = true;
      const time = Date.parse(row.ts);
      if (row.anomalyKind && (!latestKind || time > latestTime)) {
        latestTime = time;
        latestKind = row.anomalyKind;
      }
      if (row.severity && (!maxSeverity || (rank.get(row.severity) ?? 0) > (rank.get(maxSeverity) ?? 0))) {
        maxSeverity = row.severity;
      }
    }
    recoveryStarted ||= row.type === 'actions' || parseActions(row.actionTypes).length > 0;
    if (row.type !== 'action_result' || !payload || typeof payload !== 'object') return;
    const output = payload as Record<string, unknown>;
    const action = output.action ?? row.actionTypes;
    // Notification delivery, an interrupt or a queued prompt cannot prove task recovery.
    if (action === 'notify_user' || output.phase === 'notify_failed' || output.phase === 'notified') return;
    failure ||= output.ok === false || output.success === false || output.status === 'failed';
    success ||= output.phase !== 'interrupted' && output.phase !== 'recovery_sent' &&
      (output.ok === true || output.success === true || output.status === 'success');
  }
  function result() {
    const recoveryOutcome: RasTaskSummary['recoveryOutcome'] =
      !recoveryStarted ? 'none' : failure ? 'failed' : success ? 'success' : 'unknown';
    return { hasFault, latestKind, maxSeverity, recoveryStarted, recoveryOutcome };
  }
  return { add, result };
}

export function summarizeRasEvents(events: readonly RasEventWithPayload[]): RasTaskSummary {
  const faults = createRasFaultSummary();
  events.forEach(faults.add);
  const { maxSeverity, hasFault, recoveryStarted, recoveryOutcome } = faults.result();
  const anomalies = events.filter(event => event.row.type === 'anomaly');
  const actionTypes = [...new Set(events.flatMap(event => parseActions(event.row.actionTypes)))];
  return {
    count: events.length,
    kinds: [...new Set(anomalies.flatMap(({ row }) => row.anomalyKind ? [row.anomalyKind] : []))],
    maxSeverity,
    summaries: [...new Set(anomalies.flatMap(({ row }) => row.summary ? [row.summary] : []))].slice(0, 3),
    latestTs: events[0]?.row.ts ?? null,
    actionTypes,
    anomalyCount: anomalies.length,
    hasFault,
    recoveryStarted,
    recoveryOutcome,
    abortedStream: actionTypes.includes('abort_stream'),
  };
}

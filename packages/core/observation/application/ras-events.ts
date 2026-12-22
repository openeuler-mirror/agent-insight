import type { RasEventInput, RasTaskSummary } from '../interfaces/observation-ras-service';
import type { RasEventWithPayload } from '../interfaces/internal/ras-events';

const rank = new Map([['low', 1], ['medium', 2], ['high', 3], ['critical', 4]]);

export function serializeRasEvent(input: RasEventInput) {
  return JSON.stringify(input, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
  });
}

export function summarizeRasEvents(events: readonly RasEventWithPayload[]): RasTaskSummary {
  const anomalies = events.filter(event => event.row.type === 'anomaly');
  const parseActions = (value: string | null) => value?.split(',').map(item => item.trim()).filter(Boolean) ?? [];
  const actionTypes = [...new Set(events.flatMap(event => parseActions(event.row.actionTypes)))];
  const recoveryStarted = actionTypes.length > 0 || events.some(event => event.row.type === 'actions');
  const results = events.filter(event => event.row.type === 'action_result' && event.payload && typeof event.payload === 'object');
  // Notification delivery is diagnostic. An interrupt or a queued prompt cannot prove task recovery.
  const outputs = results.flatMap(event => {
    const output = event.payload as Record<string, unknown>;
    const action = output.action ?? event.row.actionTypes;
    if (action === 'notify_user' || output.phase === 'notify_failed' || output.phase === 'notified') return [];
    return [output];
  });
  const failure = outputs.some(output => output.ok === false || output.success === false || output.status === 'failed');
  const success = outputs.some(output => output.phase !== 'interrupted' && output.phase !== 'recovery_sent' &&
    (output.ok === true || output.success === true || output.status === 'success'));
  const severity = anomalies.flatMap(({ row }) => row.severity ? [row.severity] : []);
  return {
    count: events.length,
    kinds: [...new Set(anomalies.flatMap(({ row }) => row.anomalyKind ? [row.anomalyKind] : []))],
    maxSeverity: severity.sort((left, right) => (rank.get(right) ?? 0) - (rank.get(left) ?? 0))[0] ?? null,
    summaries: [...new Set(anomalies.flatMap(({ row }) => row.summary ? [row.summary] : []))].slice(0, 3),
    latestTs: events[0]?.row.ts ?? null,
    actionTypes,
    anomalyCount: anomalies.length,
    hasFault: anomalies.length > 0,
    recoveryStarted,
    recoveryOutcome: !recoveryStarted ? 'none' : failure ? 'failed' : success ? 'success' : 'unknown',
    abortedStream: actionTypes.includes('abort_stream'),
  };
}

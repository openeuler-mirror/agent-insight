import type { RasEvent, RasEventInput, RasTaskSummary } from '../interfaces/observation-ras-service';

export interface RasEventWithPayload {
  readonly row: RasEvent;
  readonly payload: RasEventInput['payload'];
}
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
  const outputs = results.map(event => event.payload as Record<string, unknown>);
  const failure = outputs.some(output => output.ok === false || output.success === false || output.status === 'failed');
  const success = outputs.some(output => output.ok === true || output.success === true || output.status === 'success');
  const severity = anomalies.flatMap(({ row }) => row.severity ? [row.severity] : []);
  return {
    count: events.length,
    kinds: [...new Set(anomalies.flatMap(({ row }) => row.anomalyKind ? [row.anomalyKind] : []))],
    maxSeverity: severity.sort((left, right) => (rank.get(right) ?? 0) - (rank.get(left) ?? 0))[0] ?? null,
    summaries: [...new Set(anomalies.flatMap(({ row }) => row.summary ? [row.summary] : []))].slice(0, 3),
    latestTs: events[0]?.row.ts ?? null,
    actionTypes,
    hasFault: anomalies.length > 0,
    recoveryStarted,
    recoveryOutcome: !recoveryStarted ? 'none' : failure ? 'failed' : success ? 'success' : 'unknown',
    abortedStream: actionTypes.includes('abort_stream'),
  };
}

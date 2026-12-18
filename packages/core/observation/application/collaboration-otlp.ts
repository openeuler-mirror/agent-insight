import type { CollaborationBindingInput, CollaborationEventInput } from '../interfaces/observation-relationships-service';
import type { ObservedLog } from '../interfaces/observation-telemetry-service';
import { observationError } from '../validation/observation-errors';
import { parseCollaborationBinding, parseCollaborationEvent } from '../validation/observation-relationship-input';
import { decodeOtlpValue } from './trace-input';

type CollaborationLog =
  | { kind: 'session'; value: CollaborationBindingInput }
  | { kind: 'event'; value: CollaborationEventInput };

export function parseCollaborationLogs(logs: readonly ObservedLog[]): CollaborationLog[] {
  const events: CollaborationLog[] = [];
  for (const { payload } of logs) {
    const name = payload.eventName;
    if (name !== 'agent_insight.collaboration.session' && name !== 'agent_insight.collaboration.event') continue;
    let body: unknown;
    try {
      body = decodeOtlpValue(payload.body);
    } catch {
      throw observationError('OBSERVATION_RELATIONSHIP_INGEST_INVALID', 'invalid-input', 'Provide valid collaboration report data.');
    }
    if (name === 'agent_insight.collaboration.session') events.push({ kind: 'session', value: parseCollaborationBinding(body) });
    else events.push({ kind: 'event', value: parseCollaborationEvent(body) });
  }
  return events;
}

import type { CollaborationBindingInput, CollaborationEventInput } from '../interfaces/observation-relationships-service';
import type { ObservationValue } from '../interfaces/trace-service';
import { observationError } from './observation-errors';

const invalid = () => observationError('OBSERVATION_RELATIONSHIP_INGEST_INVALID', 'invalid-input', 'Provide valid collaboration report data.');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw invalid();
  return value;
}

function timestamp(value: unknown) {
  const date = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(date)) throw invalid();
  return new Date(date).toISOString();
}

function identifier(value: unknown) {
  const id = text(value, 128);
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw invalid();
  return id;
}

export function parseCollaborationEvent(input: unknown): CollaborationEventInput {
  const data = object(input);
  return {
    collaborationId: identifier(data.collaborationId), eventId: identifier(data.eventId),
    fromSessionId: text(data.fromSessionId, 512), toSessionId: text(data.toSessionId, 512),
    description: text(data.description, 500), content: data.content === undefined ? undefined : text(data.content, 4000),
    observedAt: data.observedAt === undefined ? undefined : timestamp(data.observedAt), fromLocator: data.fromLocator as ObservationValue,
  };
}

export function parseCollaborationBinding(input: unknown): CollaborationBindingInput {
  const data = object(input);
  const clock = data.eventClock;
  if (clock !== undefined && clock !== 'unknown' && clock !== 'source_session' && clock !== 'synchronized') throw invalid();
  return {
    collaborationId: identifier(data.collaborationId), sessionId: text(data.sessionId, 512),
    traceSessionId: text(data.traceSessionId, 512), eventClock: clock,
  };
}

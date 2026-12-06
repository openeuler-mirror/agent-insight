import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCollaborationLogs } from '../../../../packages/core/observation/application/collaboration-otlp';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const session = { collaborationId: 'workflow-one', sessionId: 'worker', traceSessionId: 'session-one' };
const log = (eventName: string, entries: Record<string, string>, framework = 'mcts-xgovernor') => ({
  framework,
  payload: { eventName, body: { kvlistValue: {
    values: Object.entries(entries).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  } } },
});

test('distributed collaboration logs preserve session and edge payloads', () => {
  const event = { collaborationId: session.collaborationId, eventId: 'delegation-one',
    fromSessionId: 'worker', toSessionId: 'reviewer', description: 'Review the report' };
  assert.deepEqual(parseCollaborationLogs([
    log('agent_insight.collaboration.session', session),
    log('agent_insight.collaboration.event', event, 'second-worker'),
    log('agent_insight.other.event', event),
  ]), [
    { kind: 'session', value: { ...session, eventClock: undefined } },
    { kind: 'event', value: { ...event, content: undefined, observedAt: undefined, fromLocator: undefined } },
  ]);
});

test('an invalid recognized collaboration log fails before any records are applied', () => {
  assert.throws(() => parseCollaborationLogs([
    log('agent_insight.collaboration.session', session),
    log('agent_insight.collaboration.event', { eventId: 'missing-fields' }),
  ]), (error: unknown) => error instanceof ApplicationError &&
    error.definition.code === 'OBSERVATION_RELATIONSHIP_INGEST_INVALID');
});

import { createHash } from 'node:crypto';
import type { CollaborationBindingInput, CollaborationEventInput, GoalPlusSnapshot, GoalPlusSnapshotBatch, GoalPlusSnapshotIssue } from './observation-relationships-service';
import type { ObservationValue } from './trace-service';
import { observationError } from './observation-errors';

const invalid = () => observationError('OBSERVATION_RELATIONSHIP_INGEST_INVALID', 'invalid-input', 'Provide valid relationship identifiers and snapshot metadata.');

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
const kinds = ['goal', 'goal_event', 'frozen_spec', 'run', 'candidate', 'agent_session', 'best', 'report_meta'] as const;
const digest = /^sha256:[a-f0-9]{64}$/;
const parentIds = new Set(['goalId', 'specId', 'runId', 'candidateId', 'agentSessionId']);

function goalPlusTimestamp(value: unknown) {
  if (typeof value !== 'string' || !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(value)) throw invalid();
  return timestamp(value);
}
function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) throw invalid();
  return value;
}
function goalPlusParents(input: unknown) {
  return Object.fromEntries(Object.entries(object(input)).map(([key, value]) => {
    if (key === 'goalRevision') return [key, positiveInteger(value)];
    if (!parentIds.has(key)) throw invalid();
    return [key, text(value, 240).trim()];
  }));
}
function goalPlusMode(input: unknown) {
  const value = object(input);
  if (value.contentMode !== 'bounded' && value.contentMode !== 'metadata-only') throw invalid();
  for (const fields of [value.truncatedFields, value.removedFields]) {
    if (!Array.isArray(fields) || fields.length > 256 ||
        fields.some(field => typeof field !== 'string' || field.length > 240)) throw invalid();
  }
  return value.contentMode;
}

export function parseGoalPlusSnapshotBatch(input: unknown): GoalPlusSnapshotBatch {
  const data = object(input);
  const source = object(data.source);
  const sourceId = text(source.sourceId, 160).trim();
  const workspaceFingerprint = text(source.workspaceFingerprint, 71);
  if (data.format !== 'agent-insight.goal-plus-batch' || data.version !== 1 ||
      !Array.isArray(data.snapshots) || data.snapshots.length > 100 || !digest.test(workspaceFingerprint)) throw invalid();
  const collectorVersion = text(source.collectorVersion, 80).trim();
  const snapshots: GoalPlusSnapshot[] = [];
  const indices: number[] = [];
  const issues: GoalPlusSnapshotIssue[] = [];
  data.snapshots.forEach((input, index) => {
    let snapshotId: string | undefined;
    try {
      const value = object(input);
      const kind = kinds.find(kind => kind === value.kind);
      snapshotId = text(value.snapshotId, 71);
      const contentHash = text(value.contentHash, 71);
      if (value.format !== 'agent-insight.goal-plus-snapshot' || value.version !== 1 || !kind ||
          !/^gpsnap_[a-f0-9]{64}$/.test(snapshotId) || !digest.test(contentHash) ||
          Buffer.byteLength(JSON.stringify(input)) > 256 * 1024) throw invalid();
      const snapshotSource = text(value.sourceId, 160).trim();
      const objectKey = text(value.objectKey, 240).trim();
      const expectedId = 'gpsnap_' + createHash('sha256').update([snapshotSource, kind, objectKey, contentHash].join('\u001f')).digest('hex');
      if (snapshotSource !== sourceId || snapshotId !== expectedId) {
        issues.push({ index, snapshotId, code: snapshotSource !== sourceId ? 'GOAL_PLUS_SOURCE_MISMATCH' : 'GOAL_PLUS_IDENTITY_MISMATCH',
          message: snapshotSource !== sourceId ? 'Snapshot source differs from the batch source.' : 'Snapshot ID does not match its content key.' });
        return;
      }
      snapshots.push({
        snapshotId, sourceId: snapshotSource, kind, objectKey, parentKeys: goalPlusParents(value.parentKeys),
        payload: object(value.payload), observedAt: goalPlusTimestamp(value.observedAt), contentHash,
        sourceSchemaVersion: value.sourceSchemaVersion === undefined ? undefined : positiveInteger(value.sourceSchemaVersion),
        contentMode: goalPlusMode(value.redaction),
      });
      indices.push(index);
    } catch {
      issues.push({ index, snapshotId, code: 'GOAL_PLUS_SNAPSHOT_INVALID', message: 'Snapshot fields are invalid or exceed the size limit.' });
    }
  });
  return {
    source: { sourceId, workspaceFingerprint, collectorVersion,
      label: source.label === undefined ? undefined : text(source.label, 160).trim(),
      lastSeenAt: source.scanCompletedAt === undefined ? undefined : goalPlusTimestamp(source.scanCompletedAt),
      semanticCheckpoint: source.semanticCheckpoint === undefined ? undefined : object(source.semanticCheckpoint),
    },
    snapshots, indices, invalid: issues,
  };
}

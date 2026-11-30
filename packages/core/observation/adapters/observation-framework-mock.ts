import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { observationError } from '../observation-errors';
import type { FrameworkContextItem, FrameworkUpload, ObservationFrameworkService } from '../observation-framework-service';
import type { ObservationService } from '../trace-service';

interface UploadState {
  readonly startedAt: string;
  completedAt?: string;
}
interface ContextState {
  readonly traces: Map<string, UploadState>;
  readonly starts: Map<string, number>;
  readonly supplements: Map<string, FrameworkContextItem[]>;
}
const sha = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const nanos = (milliseconds: number) => String(BigInt(milliseconds) * 1_000_000n);

function attr(key: string, data: unknown) {
  return data === undefined ? [] : [{ key, value: { stringValue: typeof data === 'string' ? data : JSON.stringify(data) } }];
}

function otlp(traceId: string, upload: FrameworkUpload, start: number) {
  const rootSpanId = sha([traceId, 'root']).slice(0, 16);
  const end = upload.interactions.reduce((latest, row) => Math.max(latest, row.timestamp ?? latest), start);
  const spans = [{
    traceId, spanId: rootSpanId, name: upload.query?.trim() || upload.agentName?.trim() || upload.framework,
    startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(end),
    attributes: [
      ...attr('agent.framework', upload.framework), ...attr('agent.name', upload.agentName),
      ...attr('task.id', upload.taskId), ...attr('input', upload.query),
      ...attr('output', upload.result), ...attr('skill.name', upload.skill), ...attr('skill.version', upload.skillVersion),
    ],
  }, ...upload.interactions.map((row, position) => {
    const time = row.timestamp ?? start;
    return {
      traceId, spanId: sha([traceId, position]).slice(0, 16), parentSpanId: rootSpanId,
      name: row.type?.trim() || row.role?.trim() || 'interaction',
      startTimeUnixNano: nanos(time), endTimeUnixNano: nanos(time),
      attributes: [...attr('role', row.role), ...attr('content', row.content), ...attr('interaction.data', row.data)],
    };
  })];
  return { traceId, payload: new TextEncoder().encode(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] })) };
}

export function createObservationFrameworkMock({
  observation, now = Date.now,
}: { observation: Pick<ObservationService, 'acceptOtlp'>; now?: () => number }): ObservationFrameworkService {
  const hosting = new Map<string, ContextState>();

  function scope(context: WorkspaceContext) {
    const key = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let state = hosting.get(key);
    if (!state) {
      state = { traces: new Map(), starts: new Map(), supplements: new Map() };
      hosting.set(key, state);
    }
    return state;
  }

  return {
    async uploadInteractions(context, upload) {
      const state = scope(context);
      const key = upload.framework + '\0' + upload.taskId;
      const before = state.traces.get(key);
      const traceId = sha([context.projectId, context.workspaceId, context.principalId, upload]).slice(0, 32);
      const observedStart = upload.timestamp ?? (before ? Date.parse(before.startedAt) : now());
      const start = state.starts.get(traceId) ?? upload.interactions.reduce((earliest, row) =>
        row.timestamp === undefined ? earliest : Math.min(earliest, row.timestamp), observedStart);
      state.starts.set(traceId, start);
      const encoded = otlp(traceId, upload, start);
      await observation.acceptOtlp(context, encoded.payload, 'framework:' + encoded.traceId);
      const current = state.traces.get(key);
      const completedAt = current?.completedAt ?? (upload.completed ? new Date(now()).toISOString() : undefined);
      const earliest = current ? Math.min(start, Date.parse(current.startedAt)) : start;
      state.traces.set(key, { startedAt: new Date(earliest).toISOString(), completedAt });
      return { success: true, upload_id: encoded.traceId, in_progress: !completedAt, auto_evaluation: false, message: 'Interactions accepted.' };
    },
    async completeOpenCodeSession(context, taskId, completedAt) {
      const state = scope(context);
      const key = 'opencode\0' + taskId;
      const session = state.traces.get(key);
      if (!session) throw observationError('OBSERVATION_OPEN_CODE_SESSION_NOT_FOUND', 'not-found', 'OpenCode session not found.');
      session.completedAt ??= completedAt ?? new Date(now()).toISOString();
      return { success: true, task_id: taskId, endTime: session.completedAt };
    },
    async supplementClaudeContext(context, sessionId, items) {
      const state = scope(context);
      const saved = state.supplements.get(sessionId) ?? [];
      const known = new Set(saved.map(sha));
      let stored = 0;
      let truncated = 0;
      for (const item of items) {
        const digest = sha(item);
        if (known.has(digest)) continue;
        if (saved.length >= 512) { truncated++; continue; }
        saved.push(structuredClone(item));
        known.add(digest);
        stored++;
      }
      state.supplements.set(sessionId, saved);
      return { status: 'accepted', received: items.length, stored, truncated, sessionId };
    },
  };
}

import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { FrameworkContextItem, ObservationFrameworkService } from '../observation-framework-service';
import type { ObservationService, ObservationSpan, ObservationValue } from '../trace-service';
import { observationError } from '../observation-errors';

export interface FrameworkSessionState {
  readonly traceId: string;
  readonly framework: string;
  readonly taskId: string;
  readonly startedAt: number;
  readonly completedAt?: string;
  readonly query?: string;
  readonly agentName?: string;
  readonly skill?: string;
  readonly skillVersion?: string;
}

export interface FrameworkIntakeLedger {
  register(context: WorkspaceContext, id: string, transition: (previous?: FrameworkSessionState) => FrameworkSessionState): Promise<FrameworkSessionState>;
  recordSupplements(context: WorkspaceContext, id: string, items: readonly FrameworkContextItem[]): Promise<{
    state?: FrameworkSessionState; stored: number; truncated: number;
  }>;
  supplements(context: WorkspaceContext, id: string): Promise<readonly FrameworkContextItem[]>;
}

const canonical = (data: unknown) => JSON.stringify(data, (_, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : value,
);
export const frameworkDigest = (data: unknown) => createHash('sha256').update(canonical(data)).digest('hex');
const nanos = (time: number) => String(BigInt(time) * 1_000_000n);
const traceRoot = (id: string) => frameworkDigest([id, 'root']).slice(0, 16);
const claudeAliases = new Set(['claude', 'claudecode', 'claude-code', 'claude_code']);
const frameworkName = (value: string) => claudeAliases.has(value.trim().toLowerCase()) ? 'claudecode' : value.trim().toLowerCase();
const sessionKey = (framework: string, taskId: string) => frameworkDigest([framework, taskId]);

function encodeValue(value: ObservationValue): unknown {
  if (value === null) return {};
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') return { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  return { kvlistValue: { values: attributes(value as Readonly<Record<string, ObservationValue>>) } };
}

function attributes(values: Readonly<Record<string, ObservationValue | undefined>>) {
  return Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [{ key, value: encodeValue(value) }]);
}

function span(state: FrameworkSessionState, key: string, name: string, time: number,
  values: Readonly<Record<string, ObservationValue | undefined>>, root = false) {
  const id = traceRoot(state.traceId);
  return {
    traceId: state.traceId, spanId: root ? id : frameworkDigest([state.traceId, key]).slice(0, 16),
    parentSpanId: root ? undefined : id, name, startTimeUnixNano: nanos(time), endTimeUnixNano: root ? undefined : nanos(time),
    attributes: attributes(values),
  };
}

export function frameworkCompletion(spans: readonly ObservationSpan[], root: ObservationSpan | undefined) {
  if (root?.attributes['agent_insight.framework.intake'] !== true) return;
  return spans.find(item => item.parentSpanId === root.spanId && item.attributes['agent_insight.framework.completed'] === true);
}

export function createStoredObservationFramework(
  ledger: FrameworkIntakeLedger,
  observation: Pick<ObservationService, 'acceptOtlp'>,
  now = Date.now,
  readSkillScore?: (context: WorkspaceContext, skill: string) => Promise<number | undefined>,
): ObservationFrameworkService {
  async function publish(context: WorkspaceContext, spans: ReturnType<typeof span>[]) {
    if (!spans.length) return;
    const payload = { resourceSpans: [{ scopeSpans: [{ spans }] }] };
    await observation.acceptOtlp(context, Buffer.from(canonical(payload)), 'framework:' + frameworkDigest(payload));
  }

  async function complete(context: WorkspaceContext, state: FrameworkSessionState) {
    if (!state.completedAt) return;
    await publish(context, [span(state, 'completion', 'session.complete', Date.parse(state.completedAt), {
      'agent_insight.framework.completed': true,
    })]);
  }

  async function publishSupplements(context: WorkspaceContext, state: FrameworkSessionState, key: string) {
    const items = await ledger.supplements(context, key);
    await publish(context, items.map(item => span(state, 'supplement:' + frameworkDigest(item), item.kind, state.startedAt, {
      'agent_insight.framework.context_kind': item.kind, context: item.value,
    })));
  }

  return {
    async uploadInteractions(context, upload) {
      const framework = frameworkName(upload.framework);
      const taskId = upload.taskId.trim();
      const key = sessionKey(framework, taskId);
      const initial = upload.timestamp ?? now();
      const startedAt = upload.interactions.reduce((time, item) => Math.min(time, item.timestamp ?? time), initial);
      const observedAt = upload.interactions.reduce((time, item) => Math.max(time, item.timestamp ?? time), initial);
      const state = await ledger.register(context, key, previous => {
        const session: FrameworkSessionState = previous ?? {
          traceId: frameworkDigest([context.projectId, context.workspaceId, context.principalId, key]).slice(0, 32),
          framework, taskId, startedAt, query: upload.query, agentName: upload.agentName, skill: upload.skill, skillVersion: upload.skillVersion,
        };
        if (session.completedAt || (framework === 'opencode' && !upload.completed)) return session;
        return { ...session, completedAt: new Date(Math.max(session.startedAt, observedAt)).toISOString() };
      });

      const skillScore = state.skill ? await readSkillScore?.(context, state.skill) : undefined;
      const root = span(state, 'root', state.query?.trim() || state.agentName?.trim() || state.framework, state.startedAt, {
        'agent_insight.framework.intake': true, 'agent_insight.source': 'framework_upload',
        'agent.framework': state.framework, 'agent.name': state.agentName, 'task.id': state.taskId, input: state.query,
        'skill.name': state.skill, 'skill.version': state.skillVersion, 'agent_insight.skill.score': skillScore,
      }, true);
      const interactions = upload.interactions.map((item, index) => {
        const eventHash = frameworkDigest([index, item]);
        return span(state, 'interaction:' + eventHash, item.type?.trim() || item.role?.trim() || 'interaction',
          item.timestamp ?? state.startedAt, { role: item.role, content: item.content, interaction: item.data });
      });
      if (upload.result !== undefined) {
        const at = upload.timestamp ?? upload.interactions.reduce((last, item) => Math.max(last, item.timestamp ?? last), state.startedAt);
        interactions.push(span(state, 'result:' + frameworkDigest([at, upload.result]), 'session.output', at,
          { 'agent_insight.framework.output': upload.result, role: 'assistant', content: upload.result }));
      }
      await publish(context, [root, ...interactions]);
      if (framework === 'claudecode') await publishSupplements(context, state, key);
      await complete(context, state);

      return { success: true, upload_id: state.traceId, in_progress: !state.completedAt,
        auto_evaluation: false, message: 'Interactions accepted.' };
    },
    async completeOpenCodeSession(context, taskId, completedAt) {
      const id = taskId.trim();
      const state = await ledger.register(context, sessionKey('opencode', id), previous => {
        if (!previous) throw observationError('OBSERVATION_OPEN_CODE_SESSION_NOT_FOUND', 'not-found', 'OpenCode session not found.');
        if (previous.completedAt) return previous;
        const time = completedAt === undefined ? now() : Date.parse(completedAt);
        if (time < previous.startedAt) {
          throw observationError('OBSERVATION_FRAMEWORK_INVALID', 'invalid-input', 'Completion precedes the first session event.');
        }
        return { ...previous, completedAt: new Date(time).toISOString() };
      });
      await complete(context, state);
      return { success: true, task_id: id, endTime: state.completedAt! };
    },
    async supplementClaudeContext(context, sessionId, items) {
      const id = sessionId.trim();
      const key = sessionKey('claudecode', id);
      const { state, stored, truncated } = await ledger.recordSupplements(context, key, items);
      if (state) await publishSupplements(context, state, key);
      return { status: 'accepted', received: items.length, stored, truncated, sessionId: id };
    },
  };
}

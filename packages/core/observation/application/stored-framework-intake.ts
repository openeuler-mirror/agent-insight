import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { FrameworkContextItem, ObservationFrameworkService } from '../interfaces/observation-framework-service';
import type { NormalizedTraceIntake, ObservationSpan, ObservationValue } from '../interfaces/trace-service';
import { observationError } from '../validation/observation-errors';
import { projectOpenCodeSnapshot } from '../adapters/opencode-snapshot-spans';
import { canonicalObservationJson } from './trace-input';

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
  readonly logAnchor?: {
    readonly spanId: string;
    readonly timeUnixNano: string;
    readonly initialReplayComplete?: true;
  };
}

export interface FrameworkIntakeLedger {
  register(context: WorkspaceContext, id: string, transition: (previous?: FrameworkSessionState) => FrameworkSessionState): Promise<FrameworkSessionState>;
  read(context: WorkspaceContext, id: string): Promise<FrameworkSessionState | undefined>;
  recordSupplements(context: WorkspaceContext, id: string, items: readonly FrameworkContextItem[]): Promise<{
    state?: FrameworkSessionState; stored: number; truncated: number;
  }>;
  supplements(context: WorkspaceContext, id: string): Promise<readonly FrameworkContextItem[]>;
}

export const frameworkDigest = (data: unknown) => createHash('sha256').update(canonicalObservationJson(data)).digest('hex');
const nanos = (time: number) => String(BigInt(time) * 1_000_000n);
const traceRoot = (id: string) => frameworkDigest([id, 'root']).slice(0, 16);
const claudeAliases = new Set(['claude', 'claudecode', 'claude-code', 'claude_code']);
const frameworkName = (value: string) => claudeAliases.has(value.trim().toLowerCase()) ? 'claudecode' : value.trim().toLowerCase();
const sessionKey = (framework: string, taskId: string) => frameworkDigest([framework, taskId]);
const claudeLogsKey = (taskId: string) => frameworkDigest(['claudecode', taskId, 'otlp-log']);

function span(state: FrameworkSessionState, key: string, name: string, time: number,
  values: Readonly<Record<string, ObservationValue | undefined>>, root = false, parentKey?: string, endTime = time): ObservationSpan {
  const id = traceRoot(state.traceId);
  return {
    traceId: state.traceId, spanId: root ? id : frameworkDigest([state.traceId, key]).slice(0, 16),
    parentSpanId: root ? undefined : parentKey === undefined ? id : frameworkDigest([state.traceId, parentKey]).slice(0, 16), name, startTimeUnixNano: nanos(time), endTimeUnixNano: root ? undefined : nanos(endTime),
    attributes: Object.fromEntries(Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [[key, value]])),
  };
}

export function frameworkCompletion(spans: readonly ObservationSpan[], root: ObservationSpan | undefined) {
  if (root?.attributes['agent_insight.framework.intake'] !== true) return;
  return spans.find(item => item.parentSpanId === root.spanId && item.attributes['agent_insight.framework.completed'] === true);
}

export function createStoredObservationFramework(
  ledger: FrameworkIntakeLedger,
  observation: NormalizedTraceIntake,
  now = Date.now,
  readSkillScore?: (context: WorkspaceContext, skill: string) => Promise<number | undefined>,
): ObservationFrameworkService {
  async function publish(context: WorkspaceContext, spans: readonly ObservationSpan[]) {
    if (spans.length) await observation.acceptSpans(context, spans, 'framework');
  }

  async function complete(context: WorkspaceContext, state: FrameworkSessionState) {
    if (!state.completedAt) return;
    await publish(context, [span(state, 'completion', 'session.complete', Date.parse(state.completedAt), {
      'agent_insight.framework.completed': true,
    })]);
  }

  async function publishSupplements(context: WorkspaceContext, state: FrameworkSessionState, key: string) {
    const items = await ledger.supplements(context, key);
    const anchor = state.logAnchor;
    await publish(context, items.map(item => {
      const id = 'supplement:' + frameworkDigest(item);
      const attributes = { 'agent_insight.framework.context_kind': item.kind, context: item.value };
      if (!anchor) return span(state, id, item.kind, state.startedAt, attributes);
      return { traceId: state.traceId, spanId: frameworkDigest([state.traceId, id]).slice(0, 16), parentSpanId: anchor.spanId,
        name: item.kind, startTimeUnixNano: anchor.timeUnixNano, endTimeUnixNano: anchor.timeUnixNano,
        attributes: { ...attributes, 'agent_insight.framework': 'claudecode', 'agent_insight.source': 'otlp-log' } };
    }));
  }

  return {
    async uploadInteractions(context, upload, metadata) {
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
        traceUser: metadata?.captureUsername,
        'skill.name': state.skill, 'skill.version': state.skillVersion, 'agent_insight.skill.score': skillScore,
      }, true);
      const eventKey = (item: (typeof upload.interactions)[number], index: number) => 'interaction:' + frameworkDigest([index, item]);
      const interactions = framework === 'opencode'
        ? projectOpenCodeSnapshot(upload.interactions, taskId, state.startedAt, eventKey).map(item =>
          span(state, item.key, item.name, item.start, item.attributes, false, item.parent, item.end ?? item.start))
        : upload.interactions.map((item, index) => span(state, eventKey(item, index),
          item.type?.trim() || item.role?.trim() || 'interaction',
          item.timestamp ?? state.startedAt, { role: item.role, content: item.content, interaction: item.data }));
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
    async supplementClaudeContext(context, sessionId, items) {
      const id = sessionId.trim();
      const key = sessionKey('claudecode', id);
      const { state, stored, truncated } = await ledger.recordSupplements(context, key, items);
      if (state) await publishSupplements(context, state, key);
      const logState = await ledger.read(context, claudeLogsKey(id));
      if (logState) await publishSupplements(context, logState, key);
      return { status: 'accepted', received: items.length, stored, truncated, sessionId: id };
    },
    async bindClaudeLogTrace(context, trace) {
      const id = trace.sessionId.trim();
      const key = claudeLogsKey(id);
      // Make the anchor visible before replay so concurrent supplements can publish against it.
      const state = await ledger.read(context, key) ?? await ledger.register(context, key, previous => previous ?? {
        traceId: trace.traceId, framework: 'claudecode', taskId: id, startedAt: Number(BigInt(trace.startTimeUnixNano) / 1_000_000n),
        logAnchor: { spanId: trace.spanId, timeUnixNano: trace.startTimeUnixNano },
      });
      const anchor = state.logAnchor;
      if (!anchor || anchor.initialReplayComplete) return;
      await publishSupplements(context, state, sessionKey('claudecode', id));
      await ledger.register(context, key, previous => previous?.logAnchor?.initialReplayComplete
        ? previous
        : { ...state, logAnchor: { ...anchor, initialReplayComplete: true } });
    },
  };
}

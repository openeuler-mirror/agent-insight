import { createHash, randomUUID } from 'node:crypto';
import type { AgentRuntimeProvider } from '..';
import type { CallContext } from '../../common/context/call-context';
import type { ApiError } from '../../common/errors/safe-error';
import { ApplicationError } from '../../common/errors/runtime';
import type {
  AgentConsoleInput, AgentConsoleResult, AgentRuntimeConsoleService, AgentRuntimeSummary, ConsoleEvent, ConsoleTask, InteractionReply,
} from '../console-service';

const questionRuntime = 'mock-console';
const permissionRuntime = 'mock-console-permissions';
const concurrent = 8;
const taskLimit = 256;

interface Session {
  id: string;
  runtimeId: string;
  autoAllow: boolean;
}
interface Interaction {
  id: string;
  kind: 'question' | 'permission';
  respond(reply: InteractionReply['reply']): void;
}
interface StreamRecord {
  first: ConsoleEvent[];
  terminal: Promise<ConsoleEvent[]>;
  pending?: Interaction;
}
interface Scope {
  selectedId: string | null;
  checkedAt: number;
  sessions: Map<string, Session>;
  tasks: Map<string, ConsoleTask>;
  streams: Map<string, StreamRecord>;
  operations: Map<string, { hash: string; result: AgentConsoleResult | StreamRecord | true }>;
}

function runtimeError(code: string, category: 'conflict' | 'not-found' | 'capacity' | 'invalid-input', safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: category === 'capacity' });
}
const notFound = () => runtimeError('RUNTIME_RESOURCE_NOT_FOUND', 'not-found', 'The runtime session or interaction was not found.');
const conflict = (message: string) => runtimeError('RUNTIME_STATE_CONFLICT', 'conflict', message);
const unavailable = () => runtimeError('RUNTIME_SELECTION_UNAVAILABLE', 'conflict', 'The requested runtime is unavailable in the selected mode.');
const capacity = () => runtimeError('RUNTIME_CAPACITY', 'capacity', 'The runtime Mock has reached its request capacity.');

function defaultReport(error: ApplicationError, context: CallContext): ApiError {
  const { code, safeMessage: message, retryable } = error.definition;
  return { code, message, retryable, request_id: context.requestId, error_id: randomUUID() };
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function readable(record: StreamRecord): AsyncIterable<ConsoleEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      yield* record.first;
      yield* await record.terminal;
    },
  };
}

export function createAgentRuntimeConsoleMock({
  configuredRuntime, reportError = defaultReport, now = Date.now,
}: {
  configuredRuntime?: Pick<AgentRuntimeProvider, 'key'>;
  reportError?: (error: ApplicationError, context: CallContext) => ApiError;
  now?: () => number;
} = {}): AgentRuntimeConsoleService {
  const scopes = new Map<string, Scope>();
  const items: AgentRuntimeSummary[] = [
    { id: questionRuntime, label: 'Mock Console (question)', enabled: true, status: 'available', capabilities: ['session-resume', 'timeout'] },
    { id: permissionRuntime, label: 'Mock Console (permission)', enabled: true, status: 'available', capabilities: ['tool-policy', 'session-resume', 'timeout'] },
  ];
  if (configuredRuntime && !items.some(item => item.id === configuredRuntime.key)) {
    items.push({ id: configuredRuntime.key, label: configuredRuntime.key === 'opencode' ? 'OpenCode' : configuredRuntime.key,
      enabled: false, status: 'available', capabilities: [], reasonCode: 'RUNTIME_CONSOLE_SIMULATED_ONLY' });
  }

  function scope(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let value = scopes.get(key);
    if (!value) {
      if (scopes.size >= 64) throw capacity();
      value = { selectedId: null, checkedAt: now(), sessions: new Map(), tasks: new Map(), streams: new Map(), operations: new Map() };
      scopes.set(key, value);
    }
    return value;
  }

  function settings(state: Scope) {
    return { items: structuredClone(items), checkedAt: new Date(state.checkedAt).toISOString(),
      selectedId: state.selectedId, effectiveId: state.selectedId ?? questionRuntime };
  }

  function session(state: Scope, input: AgentConsoleInput) {
    if (input.sessionId) {
      const previous = state.sessions.get(input.sessionId);
      if (!previous) throw notFound();
      if (input.agent !== undefined && previous.runtimeId !== input.agent) throw conflict('The session is pinned to another runtime.');
      return previous;
    }
    if (state.sessions.size >= taskLimit) throw capacity();
    const runtimeId = input.agent ?? state.selectedId ?? questionRuntime;
    if (!items.some(item => item.id === runtimeId && item.enabled)) throw unavailable();
    const created = { id: 'mock-agent-session-' + randomUUID(), runtimeId, autoAllow: false };
    state.sessions.set(created.id, created);
    return created;
  }

  function replay<T>(state: Scope, key: string, digest: string): T | undefined {
    const prior = state.operations.get(key);
    if (prior && prior.hash !== digest) throw conflict('The request key was already used with different input.');
    if (!prior && state.operations.size >= taskLimit * 3) throw capacity();
    return prior?.result as T | undefined;
  }

  function requireSlot(state: Scope) {
    if (state.tasks.size >= taskLimit || [...state.tasks.values()].filter(task => task.status === 'running').length >= concurrent) throw capacity();
  }

  function taskOf(state: Scope, input: AgentConsoleInput, type: ConsoleTask['taskType']) {
    const time = now();
    const task: ConsoleTask = { id: 'mock-agent-job-' + randomUUID(), taskType: type,
      queuedAt: time, startedAt: time, endedAt: null, status: 'running',
      ...(input.sessionTitle && { label: input.sessionTitle }),
      ...(input.skill && { skill: input.skill }),
      ...(input.skillVersion !== undefined && { skillVersion: input.skillVersion }),
    };
    state.tasks.set(task.id, task);
    return task;
  }

  function done(task: ConsoleTask, instance: Session, input: AgentConsoleInput, outcome: AgentConsoleResult['stats']['interaction'], extra?: string): AgentConsoleResult {
    task.endedAt = now();
    task.status = 'done';
    return {
      sessionId: instance.id, output: 'Mock response: ' + input.query + (extra ? '\n' + extra : ''),
      ...(input.skill !== undefined && { skillResolved: false }),
      stats: { simulated: true, runtimeId: instance.runtimeId, interaction: outcome },
    };
  }

  return {
    async settings(context, refresh) {
      const state = scope(context);
      if (refresh) state.checkedAt = now();
      return settings(state);
    },
    async setPreference(context, runtimeId) {
      const state = scope(context);
      if (runtimeId !== null && !items.some(item => item.id === runtimeId && item.enabled)) throw unavailable();
      state.selectedId = runtimeId;
      return settings(state);
    },
    async run(context, input, key) {
      const state = scope(context);
      const op = 'run:' + key;
      const digest = hash(input);
      const prior = replay<AgentConsoleResult>(state, op, digest);
      if (prior) return structuredClone(prior);
      requireSlot(state);
      const instance = session(state, input);
      const result = done(taskOf(state, input, 'agent-run'), instance, input, input.interactionPolicy);
      state.operations.set(op, { hash: digest, result });
      return structuredClone(result);
    },
    async stream(context, input, key) {
      const state = scope(context);
      const op = 'stream:' + key;
      const digest = hash(input);
      const prior = replay<StreamRecord>(state, op, digest);
      if (prior) return readable(prior);
      requireSlot(state);
      const instance = session(state, input);
      const task = taskOf(state, input, 'agent-stream');
      const streamId = 'mock-agent-stream-' + randomUUID();
      const first: ConsoleEvent[] = [{ event: 'ready', data: { streamId } }, { event: 'text', data: { delta: 'Mock runtime is reviewing the input.\n' } }];
      let complete!: (events: ConsoleEvent[]) => void;
      const terminal = new Promise<ConsoleEvent[]>(resolve => { complete = resolve; });
      const record: StreamRecord = { first, terminal };
      state.streams.set(streamId, record);
      state.operations.set(op, { hash: digest, result: record });
      if (instance.autoAllow && instance.runtimeId === permissionRuntime) {
        complete([{ event: 'done', data: done(task, instance, input, 'auto-allow') }]);
        return readable(record);
      }

      const requestId = 'mock-agent-interaction-' + randomUUID();
      const kind = instance.runtimeId === permissionRuntime ? 'permission' : 'question';
      first.push(kind === 'permission'
        ? { event: kind, data: { requestId, title: 'Allow the simulated workspace read?', pattern: ['mock://workspace'] } }
        : { event: kind, data: { requestId, questions: [{ question: 'How detailed should the mock response be?',
            options: [{ label: 'Concise' }, { label: 'Detailed' }], custom: true }] } });

      const timer = setTimeout(() => {
        record.pending = undefined;
        const error = runtimeError('RUNTIME_INTERACTION_TIMEOUT', 'conflict', 'The runtime did not receive an interaction reply in time.');
        complete([{ event: 'interaction_timeout', data: { requestId, error: reportError(error, context) } },
          { event: 'done', data: done(task, instance, input, 'timed-out', 'No reply was received.') }]);
      }, Math.min(input.interactionTimeoutMs ?? 30_000, input.timeoutMs ?? 300_000));
      timer.unref();
      record.pending = {
        id: requestId, kind, respond(reply) {
          clearTimeout(timer);
          record.pending = undefined;
          if (kind === 'permission' && reply === 'always') instance.autoAllow = true;
          const accepted = reply !== null && reply !== 'reject';
          const detail = Array.isArray(reply) ? reply.flat().join(', ') : reply;
          const result = done(task, instance, input, accepted ? 'answered' : 'rejected',
            detail === null ? 'Interaction skipped.' : 'Reply: ' + detail);
          complete([{ event: 'done', data: result }]);
        },
      };
      return readable(record);
    },
    async reply(context, input, key) {
      const state = scope(context);
      const op = 'reply:' + key;
      const digest = hash(input);
      const prior = replay<true>(state, op, digest);
      if (prior) return { success: true };
      if (input.scope.kind !== 'agent-stream') throw notFound();
      const stream = state.streams.get(input.scope.streamId);
      if (!stream) throw notFound();
      const request = stream.pending;
      if (!request || request.kind !== input.kind || request.id !== input.requestId) throw notFound();
      request.respond(input.reply);
      state.operations.set(op, { hash: digest, result: true });
      return { success: true };
    },
    async background(context, query) {
      const state = scope(context);
      const rows = [...state.tasks.values()];
      const tasks = rows.filter(row => (query.skill === undefined || query.skill === row.skill) &&
        (query.version === undefined || query.version === row.skillVersion) &&
        (query.taskType === undefined || query.taskType === row.taskType)).reverse();
      const counts = { queued: 0, running: 0, done: 0, failed: 0 };
      for (const task of tasks) counts[task.status]++;
      const active = rows.filter(task => task.status === 'running').length;
      return { tasks: structuredClone(tasks), counts, snapshot: { max: concurrent, active, permitsLeft: concurrent - active, waiting: 0 } };
    },
  };
}

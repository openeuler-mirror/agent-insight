import { createHash, randomUUID } from 'node:crypto';
import type { AgentRuntimeProvider } from '..';
import { interactionChannel } from '../application/interaction-channel';
import type { InteractiveAgentService, RuntimeDialogEvent } from '../interactive-service';
import type { CallContext } from '../../common/context/call-context';
import type { ErrorDefinition } from '../../common/errors/error-code';
import { ApplicationError } from '../../common/errors/runtime';
import type { ApiError } from '../../common/errors/safe-error';
import type { SettingDocument } from '../../settings/setting-service';
import type { AgentConsoleInput, AgentConsoleResult, AgentRuntimeConsoleService, ConsoleEvent, ConsoleTask } from '../console-service';

interface JournalTask {
  key: string;
  fingerprint: string;
  sessionId: string;
  query: string;
  task: ConsoleTask;
  expiresAt: number;
  result?: AgentConsoleResult;
  failure?: ErrorDefinition;
}

interface ConsoleJournal {
  preferredId: string | null;
  jobs: JournalTask[];
}

export const emptyConsoleJournal = (): ConsoleJournal => ({ preferredId: null, jobs: [] });
const retainedJobs = 24;
const promptLimit = 24 * 1024;
const responseLimit = 64 * 1024;
const leaseMarginMs = 10_000;
const deny = 'auto-deny';

function error(code: string, category: ErrorDefinition['category'], message: string) {
  return new ApplicationError({ code, category, safeMessage: message, retryable: false });
}

const stale = () => error('RUNTIME_AGENT_ATTEMPT_EXPIRED', 'conflict', 'This runtime attempt expired. Submit a new request to run it again.');
const cancelled = () => error('RUNTIME_AGENT_CANCELLED', 'conflict', 'The Agent request was cancelled.');
const unavailable = () => error('RUNTIME_ADAPTER_UNAVAILABLE', 'unavailable', 'No Agent runtime is configured.');

function expireJobs(state: ConsoleJournal, now: number) {
  for (const job of state.jobs) {
    if (job.task.status === 'running' && job.expiresAt <= now) {
      job.task = { ...job.task, status: 'failed', endedAt: now };
      job.failure = stale().definition;
    }
  }
}

export function createAgentRuntimeConsole(options: {
  runtime?: AgentRuntimeProvider;
  interactive?: InteractiveAgentService;
  journal: SettingDocument<ConsoleJournal>;
  readSkill(context: CallContext, name: string, version?: number): Promise<{ content: string }>;
  reportError(error: unknown, context: CallContext): ApiError;
  now?: () => number;
}): AgentRuntimeConsoleService {
  const { runtime, interactive, journal } = options;
  const now = options.now ?? Date.now;

  function settings(state: ConsoleJournal) {
    const runtimeId = runtime?.key ?? 'opencode';
    const configured = Boolean(runtime || interactive);
    return {
      items: [{
        id: runtimeId, label: 'OpenCode', enabled: configured, status: configured ? 'available' as const : 'adapter-missing' as const,
        capabilities: [...(runtime ? ['text-generation'] : []), ...(interactive ? ['interactive-stream'] : [])],
        ...(!configured && { reasonCode: 'RUNTIME_ADAPTER_UNAVAILABLE' }),
      }],
      checkedAt: new Date(now()).toISOString(), selectedId: state.preferredId, effectiveId: configured ? runtimeId : null,
      ...(state.preferredId && state.preferredId !== (configured ? runtimeId : undefined) && { preferenceErrorCode: 'RUNTIME_ADAPTER_UNAVAILABLE' }),
    };
  }

  async function execute(context: CallContext, input: AgentConsoleInput, key: string, kind: ConsoleTask['taskType'],
    interact?: (prompt: string) => ReturnType<InteractiveAgentService['run']>) {
    if (!runtime && !interact) throw unavailable();
    const runtimeId = runtime?.key ?? 'opencode';
    if (input.agent && input.agent !== runtimeId || input.modelConfigId) {
      throw error('RUNTIME_CONFIGURATION_PINNED', 'unsupported-operation', 'Use the Agent and model configured by the platform operator.');
    }
    if (input.skillVersion !== undefined && !input.skill) {
      throw error('RUNTIME_SKILL_REQUIRED', 'invalid-input', 'Choose a Skill before specifying its version.');
    }
    if (context.signal?.aborted) throw cancelled();
    const startedAt = now();
    const newId = 'agent-job-' + randomUUID();
    const fingerprint = createHash('sha256').update(JSON.stringify([kind, input])).digest('hex');
    const state = await journal.update(context, current => {
      expireJobs(current, startedAt);
      const prior = current.jobs.find(job => job.key === key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw error('RUNTIME_IDEMPOTENCY_CONFLICT', 'conflict', 'This key was already used for another Agent request.');
        return current;
      }
      if (current.jobs.some(job => job.task.status === 'running')) {
        throw error('RUNTIME_AGENT_BUSY', 'conflict', 'An Agent request is already running for this account.');
      }
      const sessionId = input.sessionId ?? ('agent-session-' + randomUUID());
      if (input.sessionId && !current.jobs.some(job => job.sessionId === sessionId && job.result)) {
        throw error('RUNTIME_SESSION_NOT_FOUND', 'not-found', 'The Agent session does not exist or is no longer retained.');
      }
      current.jobs = [{
        key, fingerprint, sessionId, query: input.query, expiresAt: startedAt + (input.timeoutMs ?? 120_000) + leaseMarginMs,
        task: {
          id: newId, taskType: kind, skill: input.skill, skillVersion: input.skillVersion, label: input.sessionTitle,
          status: 'running' as const, queuedAt: startedAt, startedAt, endedAt: null,
        },
      }, ...current.jobs].slice(0, retainedJobs);
      return current;
    });
    const job = state.jobs.find(item => item.key === key)!;
    if (job.result) return job.result;
    if (job.failure) throw new ApplicationError(job.failure);
    if (job.task.id !== newId) throw error('RUNTIME_AGENT_BUSY', 'conflict', 'This Agent request is still running.');

    async function settle(result?: AgentConsoleResult, failure?: ErrorDefinition) {
      await journal.update(context, current => {
        const active = current.jobs.find(item => item.task.id === newId);
        if (!active || active.task.status !== 'running' || now() >= active.expiresAt) throw stale();
        active.task = { ...active.task, status: failure ? 'failed' : 'done', endedAt: now() };
        active.result = result;
        active.failure = failure;
        return current;
      });
    }

    let result: AgentConsoleResult;
    try {
      const skill = input.skill ? await options.readSkill(context, input.skill, input.skillVersion) : undefined;
      const history = state.jobs.filter(item => item.sessionId === job.sessionId && item.result).slice(0, 2).reverse();
      const base = [input.system && 'Requested context:\n' + input.system, skill && 'Selected Skill instructions:\n' + skill.content,
        'Current request:\n' + input.query].filter(Boolean).join('\n\n');
      let prompt = base;
      if (history.length) {
        const previous = history.map(item => 'User: ' + item.query + '\nAssistant: ' + item.result!.output).join('\n\n');
        const withHistory = 'Previous turns:\n' + previous + '\n\n' + base;
        if (Buffer.byteLength(withHistory) <= promptLimit) prompt = withHistory;
      }
      if (Buffer.byteLength(prompt) > promptLimit) throw error('RUNTIME_PROMPT_TOO_LARGE', 'payload-too-large', 'The combined Agent prompt exceeds the runtime input limit.');
      const output = interact ? await interact(prompt) : await runtime!.run(context, { agentKey: runtimeId, prompt, timeoutMs: input.timeoutMs });
      if (context.signal?.aborted) throw cancelled();
      if (!output.text.trim() || Buffer.byteLength(output.text) > responseLimit) {
        throw error('RUNTIME_RESPONSE_INVALID', 'upstream-failure', 'The Agent runtime returned an empty or oversized response.');
      }
      result = { sessionId: job.sessionId, output: output.text, skillResolved: Boolean(skill),
        stats: { simulated: false, runtimeId, interaction: 'interaction' in output ? output.interaction : deny } };
    } catch (cause) {
      const failure = cause instanceof ApplicationError ? cause.definition
        : error('RUNTIME_EXECUTION_FAILED', 'upstream-failure', 'The configured Agent runtime failed.').definition;
      await settle(undefined, failure);
      throw cause;
    }
    await settle(result);
    return result;
  }

  return {
    async settings(context) { return settings(await journal.read(context)); },
    async setPreference(context, runtimeId) {
      if (runtimeId !== null && runtimeId !== (runtime?.key ?? (interactive ? 'opencode' : undefined))) throw unavailable();
      return settings(await journal.update(context, current => ({ ...current, preferredId: runtimeId })));
    },
    async run(context, { interactionPolicy, ...input }, key) {
      if (interactionPolicy !== deny) throw error('RUNTIME_INTERACTION_UNAVAILABLE', 'unsupported-operation', 'The configured Agent runtime denies tool access.');
      return execute(context, input, key, 'agent-run');
    },
    async stream(context, { interactionTimeoutMs, ...input }, key) {
      return (async function* (): AsyncIterable<ConsoleEvent> {
        const streamId = 'agent-stream-' + randomUUID();
        yield { event: 'ready', data: { streamId } };
        const events = interactionChannel<RuntimeDialogEvent>();
        const interact = interactive && ((prompt: string) => interactive.run(context, {
          scope: { kind: 'agent-stream', streamId }, prompt, interactionTimeoutMs, timeoutMs: input.timeoutMs,
        }, events.emit));
        const result = execute(context, input, key, 'agent-stream', interact).finally(events.close);
        void result.catch(() => {});
        try {
          for await (const event of events) yield event;
          const output = await result;
          yield { event: 'text', data: { delta: output.output } };
          yield { event: 'done', data: output };
        } catch (cause) {
          yield { event: 'error', data: options.reportError(cause, context) };
        }
      })();
    },
    async reply(context, input, key) {
      if (!interactive) throw error('RUNTIME_INTERACTION_UNAVAILABLE', 'unsupported-operation', 'Configure an interactive Agent runtime to answer requests.');
      return interactive.reply(context, input, key);
    },
    async background(context, query) {
      const state = await journal.read(context);
      expireJobs(state, now());
      const tasks = state.jobs.map(item => item.task).filter(item =>
        (!query.skill || item.skill === query.skill) && (query.version === undefined || item.skillVersion === query.version) &&
        (!query.taskType || item.taskType === query.taskType));
      const counts = { queued: 0, running: 0, done: 0, failed: 0 };
      for (const item of tasks) counts[item.status]++;
      const active = state.jobs.filter(item => item.task.status === 'running').length;
      return { tasks, counts, snapshot: { max: 1, permitsLeft: 1 - active, active, waiting: 0 } };
    },
  };
}

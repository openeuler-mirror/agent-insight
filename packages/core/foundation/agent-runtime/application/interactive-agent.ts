import { randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type { ApiError } from '../../common/errors/safe-error';
import type { DialogRecords, ProviderDialog } from '../adapters/dialog-records';
import type { OpenCodeInteractiveProvider } from '../adapters/opencode/interactive';
import type { InteractiveAgentService } from '../interactive-service';
import type { InteractionReply } from '../console-service';

const issue = (code: string, category: 'invalid-input' | 'unavailable' | 'forbidden', safeMessage: string) =>
  new ApplicationError({ code, category, safeMessage, retryable: false });

function workspace(context: CallContext): WorkspaceContext {
  if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
    throw issue('RUNTIME_INTERACTION_FORBIDDEN', 'forbidden', 'This interaction requires an authorized project workspace.');
  }
  return { ...context, workspaceId: context.workspaceId };
}

export function createInteractiveAgent(options: {
  provider: OpenCodeInteractiveProvider; records: DialogRecords; report(error: unknown, context: CallContext): ApiError;
}): InteractiveAgentService {
  const { provider, records } = options;
  return {
    async run(context, input, emit) {
      const workspaceContext = workspace(context);
      const timeout = AbortSignal.timeout(input.timeoutMs ?? 120_000);
      const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
      const pending = new Map<string, NodeJS.Timeout>();
      const expirations: Promise<void>[] = [];
      const seen = new Set<string>();
      let session: string | undefined;
      let timedOut = false;
      try {
        const result = await provider.run(input.prompt, signal, async (sessionId, event) => {
          session = sessionId;
          const upstreamId = event.data.requestId;
          if (seen.has(upstreamId)) return;
          if (seen.size >= 64) throw issue('RUNTIME_INTERACTION_LIMIT', 'unavailable', 'This run exceeded the number of interactive requests.');
          seen.add(upstreamId);
          const requestId = 'dialog-' + randomUUID();
          const scope = { context: workspaceContext, scope: input.scope, requestId };
          const remote: ProviderDialog = { provider: provider.id, session: sessionId, request: upstreamId, kind: event.event };
          const ttl = Math.min(input.interactionTimeoutMs ?? 30_000, input.timeoutMs ?? 120_000);
          await records.create({ ...scope, ...remote, ttl });
          emit({ ...event, data: { ...event.data, requestId } } as typeof event);
          const timer = setTimeout(() => {
            pending.delete(requestId);
            const expired = (async () => {
              if (signal.aborted || !await records.timeout(scope)) return;
              timedOut = true;
              const reply: InteractionReply = event.event === 'question'
                ? { kind: 'question', reply: null, scope: input.scope, requestId }
                : { kind: 'permission', reply: 'reject', scope: input.scope, requestId };
              emit({ event: 'interaction_timeout', data: { requestId, error: options.report(
                issue('RUNTIME_INTERACTION_TIMEOUT', 'unavailable', 'The Agent interaction timed out.'), context) } });
              await provider.reply(remote, reply);
            })().catch(error => { options.report(error, context); });
            expirations.push(expired);
          }, ttl);
          timer.unref();
          pending.set(requestId, timer);
        });
        return { text: result.text, runtimeId: 'opencode', interaction: timedOut ? 'timed-out' : seen.size ? 'answered' : 'auto-deny' };
      } finally {
        for (const timer of pending.values()) clearTimeout(timer);
        await Promise.all(expirations);
        if (session) await records.close(workspaceContext, input.scope, session);
      }
    },
    async reply(context, input, key) {
      const scope = { context: workspace(context), scope: input.scope, requestId: input.requestId };
      const remote = await records.reserve(scope, input, key);
      if (remote) {
        await provider.reply(remote, input);
        await records.answer(scope);
      }
      return { success: true };
    },
  };
}

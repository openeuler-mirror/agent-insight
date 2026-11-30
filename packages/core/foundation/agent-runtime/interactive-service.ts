import type { CallContext, WorkspaceContext } from '../common/context/call-context';
import type { ConsoleEvent, ConsoleReplyScope, InteractionReply } from './console-service';

export type RuntimePrompt = Extract<ConsoleEvent, { event: 'permission' | 'question' }>;
export type RuntimeDialogEvent = RuntimePrompt | Extract<ConsoleEvent, { event: 'interaction_timeout' }>;
export type DialogScope = { context: WorkspaceContext; scope: ConsoleReplyScope; requestId: string };

export interface InteractiveAgentService {
  run(context: CallContext, input: {
    scope: ConsoleReplyScope; prompt: string; timeoutMs?: number; interactionTimeoutMs?: number;
  }, emit: (event: RuntimeDialogEvent) => void): Promise<{ text: string; runtimeId: string; interaction: 'answered' | 'auto-deny' | 'timed-out' }>;
  reply(context: CallContext, input: InteractionReply, key: string): Promise<{ success: true }>;
}

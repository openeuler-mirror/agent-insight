import type { CallContext, WorkspaceContext } from '../../common/context/call-context';
import type { ApiError } from '../../common/errors/safe-error';

export type RuntimePrompt =
  | { event: 'permission'; data: { requestId: string; title: string; pattern?: string[] } }
  | { event: 'question'; data: { requestId: string; questions: { question: string; custom?: boolean; options?: { label: string }[] }[] } };

export type RuntimeDialogEvent = RuntimePrompt | { event: 'interaction_timeout'; data: { requestId: string; error: ApiError } };

export type RuntimeInteractionScope = { kind: 'agent-stream'; streamId: string } | { kind: 'generator'; sessionId: string };
export type InteractionReply = { requestId: string; scope: RuntimeInteractionScope } & (
  | { kind: 'permission'; reply: 'once' | 'always' | 'reject' }
  | { kind: 'question'; reply: string[] | string[][] | null }
);

export type DialogScope = { context: WorkspaceContext; scope: RuntimeInteractionScope; requestId: string };

export interface InteractiveAgentService {
  run(context: CallContext, input: {
    scope: RuntimeInteractionScope; prompt: string; timeoutMs?: number; interactionTimeoutMs?: number;
  }, emit: (event: RuntimeDialogEvent) => void): Promise<{ text: string; runtimeId: string; interaction: 'answered' | 'auto-deny' | 'timed-out' }>;
  reply(context: CallContext, input: InteractionReply, key: string): Promise<{ success: true }>;
}

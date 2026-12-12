import type { WorkspaceContext } from '../../../common/context/call-context';
import type { DialogScope, InteractionReply, RuntimeInteractionScope, RuntimePrompt } from '../interactive-service';

export type ProviderDialog = { provider: string; session: string; request: string; kind: InteractionReply['kind'] };

export interface InteractiveProvider {
  readonly key: string;
  readonly id: string;
  run(prompt: string, signal: AbortSignal, onDialog: (session: string, event: RuntimePrompt) => Promise<void>):
    Promise<{ text: string; session: string }>;
  reply(dialog: ProviderDialog, answer: InteractionReply): Promise<void>;
}

export interface DialogRecords {
  create(input: DialogScope & ProviderDialog & { ttl: number }): Promise<void>;
  reserve(input: DialogScope, reply: InteractionReply, key: string): Promise<ProviderDialog | null>;
  answer(input: DialogScope): Promise<void>;
  timeout(input: DialogScope): Promise<boolean>;
  close(context: WorkspaceContext, scope: RuntimeInteractionScope, session: string): Promise<void>;
}

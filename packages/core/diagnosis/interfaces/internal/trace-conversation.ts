import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { SettingDocument } from '../../../foundation/settings/setting-service';
import type { ObservationTraceDetail } from '../../../observation/interfaces/trace-service';
import type { DiagnosisConversation, DiagnosisSession } from '../diagnosis-service';

type Turn = { fingerprint: string; token?: string; expiresAt?: number; answer?: string };
export type TraceSessionRegistration = { readonly session: DiagnosisSession; readonly request: string };

export type TraceConversationState = Omit<DiagnosisConversation, 'sessions'> & {
  turns: Record<string, Turn>;
  registered?: readonly TraceSessionRegistration[];
};

export interface TraceConversationOptions {
  matchesExecutionId(id: string): boolean;
  readExecution(context: WorkspaceContext, id: string): Promise<ObservationTraceDetail | undefined>;
  journal(id: string, sessionId?: string): SettingDocument<TraceConversationState>;
  complete(context: WorkspaceContext, prompt: string): Promise<{ text: string } | undefined>;
}

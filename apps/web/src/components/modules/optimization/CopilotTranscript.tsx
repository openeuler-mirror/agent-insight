'use client';

import { Bot, Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { GeneratorSession } from '@/lib/api/modules/optimization/skill-workflows';
import { ApiRequestError } from '@/lib/shared/errors/api-request';

export const copilotTranscriptClass = 'min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden pb-3 overscroll-contain [scrollbar-gutter:stable]';

export function CopilotMessage({ role, content, streaming, agentLabel, visibleAgentLabel, children }: {
  role: string; content: string; streaming?: boolean; agentLabel?: string; visibleAgentLabel?: string; children?: ReactNode;
}) {
  const { t } = useI18n();
  const user = role === 'user';
  const agent = role === 'agent' || role === 'assistant';
  return <li data-speaker={role} aria-busy={streaming} aria-label={user ? t('optimization.skillGenerator.you') : agent ? agentLabel ?? visibleAgentLabel ?? t('skillWorkbench.skillWorkbench.assistant') : role}
    className={user
      ? 'ml-8 min-w-0 max-w-full overflow-hidden rounded-lg bg-primary px-3 py-2 text-xs leading-5 text-primary-foreground'
      : 'min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-card px-3 py-3'}>
    {!user && <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-foreground-muted">
      <Bot className="size-3.5" aria-hidden />{agent ? visibleAgentLabel ?? 'Skill Agent' : role}
    </div>}
    {content && <p className="whitespace-pre-wrap break-words text-xs leading-5 [overflow-wrap:anywhere]">{content}</p>}
    {children}
    {streaming && <Loader2 className="mt-2 size-3.5 animate-spin text-primary" aria-hidden />}
  </li>;
}

export type SubmittedMessage = {
  sessionId: string;
  content: string;
  previousIds: ReadonlySet<string>;
  refresh: number;
  complete?: true;
};

export function matchSubmittedPrompt(messages: GeneratorSession['messages'] = [], submission?: SubmittedMessage) {
  if (!submission) return { messages, hasSavedReply: false, showSubmittedMessage: false };
  const request = messages.findIndex(item => item.role === 'user' &&
    item.content === submission.content && !submission.previousIds.has(item.id));
  const reply = request >= 0 ? messages[request + 1] : undefined;
  const hasSavedReply = reply?.role === 'agent' && !submission.previousIds.has(reply.id);
  const showSubmittedMessage = request < 0;
  const visible = showSubmittedMessage ? [...messages, { id: 'workbench-pending', role: 'user' as const,
    content: submission.content }] : messages;
  return { messages: visible, hasSavedReply, showSubmittedMessage };
}

export function retryableConversationRead(error: unknown) {
  return error !== undefined && (!(error instanceof ApiRequestError) ||
    (![401, 403, 404].includes(error.status) && error.details.retryable));
}

export function CopilotPhaseLabel({ label }: { label: string }) {
  return <li className="flex items-center gap-2 py-1 text-[10px] font-medium text-foreground-muted">
    <span className="h-px flex-1 bg-border" />
    <span>{label}</span>
    <span className="h-px flex-1 bg-border" />
  </li>;
}

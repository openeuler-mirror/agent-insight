'use client';

import { Bot, Loader2, UserRound } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { FaultTraceNode } from '@/lib/api/fault-trace';
import { DiagnosisChatMarkdown } from './DiagnosisChatMarkdown';
import { DiagnosisNodeReference } from './DiagnosisNodeReference';

export function DiagnosisChatMessage({ role, content, createdAt, spanIds, nodes, locate, waiting }: {
  role: string;
  content: string;
  createdAt: string;
  spanIds?: readonly string[];
  nodes: ReadonlyMap<string, FaultTraceNode>;
  locate(id: string): void;
  waiting?: boolean;
}) {
  const { t, localeTag } = useI18n();
  const user = role === 'user';
  return <article className={`flex items-start gap-2 ${user ? 'flex-row-reverse' : ''}`}>
    <span aria-hidden="true" className={`mt-[18px] grid size-[26px] shrink-0 place-items-center rounded-lg ${user
      ? 'bg-foreground text-background' : 'bg-primary text-primary-foreground'}`}>{user ? <UserRound size={14} /> : <Bot size={14} />}</span>
    <div className="min-w-0 max-w-[86%]">
      <p className={`mb-1 text-[10.5px] text-foreground-muted ${user ? 'text-right' : ''}`}>
        {t(user ? 'diagnosis.fault-history.user' : 'diagnosis.fault-history.diagnosis-agent')} · {new Date(createdAt).toLocaleString(localeTag)}
      </p>
      <div className={`rounded-lg border border-border px-3 py-2 text-sm break-words ${user ? 'bg-primary-subtle' : 'bg-card'}`}>
        {!!spanIds?.length && <div className="mb-2 flex flex-wrap gap-1.5">
          {spanIds.map(id => {
            const node = nodes.get(id);
            return <DiagnosisNodeReference key={id} label={node?.name ?? id} kind={node?.kind}
              locate={node ? () => locate(id) : undefined} />;
          })}
        </div>}
        {waiting ? <p role="status" className="inline-flex items-center gap-2 text-foreground-muted">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />{t('diagnosis.diagnosis-conversation-form.thinking')}
        </p> : user ? <p className="whitespace-pre-wrap wrap-anywhere text-[13px] leading-relaxed">{content}</p>
          : <DiagnosisChatMarkdown content={content} nodes={nodes} select={locate} />}
      </div>
    </div>
  </article>;
}

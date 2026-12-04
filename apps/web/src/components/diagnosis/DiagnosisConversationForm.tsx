'use client';

import { safeUUID } from '@/lib/safe-uuid';
import { AtSign, Loader2, MessageSquare, Send } from 'lucide-react';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { createDiagnosisConversationApi, type DiagnosisQuestion } from '@/lib/api/diagnosis-conversation';
import { createFaultHistoryClient } from '@/lib/api/fault-history';
import { errorMessage } from '@/lib/errors/api-request';
import type { FaultTraceNode } from '@/lib/api/fault-trace';
import { useI18n } from '@/i18n/provider';
import { formatTraceOffset } from '@/lib/trace-duration';
import { DiagnosisNodeReference } from './DiagnosisNodeReference';
import { DiagnosisChatMessage } from './DiagnosisChatMessage';

const api = createDiagnosisConversationApi();
const sessions = createFaultHistoryClient();

export interface DiagnosisComposerHandle {
  focusForReference(): void;
}

type SubmittedQuestion = { content: string; createdAt: string; spanIds: readonly string[] };

export type SavedDiagnosisExchange = SubmittedQuestion & { reply: string };

export function DiagnosisConversationForm({ projectId, executionId, sessionId, nodes, nodeMap, executionStartedAt, spanIds,
  onSpanIdsChange, locateNode, chatTail, showSuggestions, locked, onBusyChange, onSaved, ref }: {
  projectId: string;
  executionId: string;
  sessionId?: string;
  nodes: readonly FaultTraceNode[];
  nodeMap: ReadonlyMap<string, FaultTraceNode>;
  executionStartedAt: string;
  spanIds: string[];
  onSpanIdsChange(ids: string[]): void;
  locateNode(id: string): void;
  chatTail: HTMLDivElement | null;
  showSuggestions: boolean;
  locked?: boolean;
  onBusyChange(busy: boolean): void;
  onSaved: (sessionId: string, exchange: SavedDiagnosisExchange) => void;
  ref?: Ref<DiagnosisComposerHandle>;
}) {
  const { t, localeTag } = useI18n();
  const [message, setMessage] = useState('');
  const [mention, setMention] = useState<string>();
  const [partial, setPartial] = useState('');
  const [submitted, setSubmitted] = useState<SubmittedQuestion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const current = useRef<AbortController | null>(null);
  const confirmedSession = useRef<string | undefined>(undefined);
  const replay = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const followLatest = useRef(true);
  useEffect(() => () => current.current?.abort(), []);

  useEffect(() => {
    const viewport = chatTail?.parentElement;
    if (!viewport) return;
    const measure = () => {
      followLatest.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 64;
    };
    viewport.addEventListener('scroll', measure, { passive: true });
    return () => viewport.removeEventListener('scroll', measure);
  }, [chatTail]);

  useLayoutEffect(() => {
    const viewport = chatTail?.parentElement;
    if (viewport && busy && followLatest.current) viewport.scrollTop = viewport.scrollHeight;
  }, [chatTail, busy, submitted, partial]);

  useImperativeHandle(ref, () => ({
    focusForReference() {
      setMention(undefined);
      composer.current?.focus();
    },
  }), []);

  function chooseNode(id: string) {
    if (!spanIds.includes(id) && spanIds.length < 100) onSpanIdsChange([...spanIds, id]);
    setMessage(previous => previous.replace(/(?:^|\s)@[^\s@]*$/, '').trimEnd());
    setMention(undefined);
    composer.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim() || (spanIds.length ? t('diagnosis.fault-history.explain-referenced-nodes') : '');
    if (locked || !text || current.current) return;
    setMention(undefined);
    const controller = current.current = new AbortController();
    followLatest.current = true;
    const questionMessage = { content: text, createdAt: new Date().toISOString(), spanIds: [...spanIds] };
    setSubmitted(questionMessage);
    setBusy(true);
    onBusyChange(true);
    setError(undefined);
    setPartial('');
    try {
      let readySession = sessionId ?? confirmedSession.current;
      if (!readySession) {
        const session = await sessions.ensureSession(projectId, executionId, controller.signal);
        if (controller.signal.aborted) return;
        readySession = session.id;
        confirmedSession.current = session.id;
      }
      const question: DiagnosisQuestion = {
        executionId, sessionId: readySession, message: text, ...(spanIds.length && { spanIds }),
      };
      const fingerprint = JSON.stringify(question);
      if (replay.current?.fingerprint !== fingerprint) replay.current = { fingerprint, key: safeUUID() };
      let reply = '';
      const savedSessionId = await api.ask(projectId, question, replay.current.key, delta => {
        if (controller.signal.aborted) return;
        reply += delta;
        setPartial(reply);
      }, controller.signal);
      if (controller.signal.aborted) return;
      confirmedSession.current = savedSessionId;
      replay.current = undefined;
      setMessage('');
      setSubmitted(undefined);
      onSpanIdsChange([]);
      setPartial('');
      onSaved(savedSessionId, { ...questionMessage, reply });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      current.current = null;
      onBusyChange(false);
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const candidates = mention === undefined ? [] : nodes.filter(node => !spanIds.includes(node.id) &&
    `${node.name} ${node.kind} ${node.id}`.toLocaleLowerCase(localeTag).includes(mention.toLocaleLowerCase(localeTag))).slice(0, 12);

  const executionMs = Date.parse(executionStartedAt);
  const executionStart = Number.isFinite(executionMs) ? BigInt(executionMs) * 1_000_000n : undefined;

  const chatStatus = <>
    {showSuggestions && !busy && !partial && <div className="flex flex-wrap gap-2 text-[11px] sm:pl-10">
      {['root-cause-question', 'fix-plan-question', 'slowest-node-question'].map(key => <button key={key}
        type="button" className="ai-btn-s inline-flex items-center gap-1.5" disabled={locked} onClick={() => {
          setMessage(t('diagnosis.fault-history.' + key)); composer.current?.focus();
        }}><MessageSquare size={11} aria-hidden="true" />{t('diagnosis.fault-history.' + key)}</button>)}
    </div>}
    {submitted && (busy || partial) && <>
      <DiagnosisChatMessage role="user" {...submitted} nodes={nodeMap} locate={locateNode} />
      <DiagnosisChatMessage role="assistant" content={partial} createdAt={submitted.createdAt}
        nodes={nodeMap} locate={locateNode} waiting={busy && !partial} />
    </>}
  </>;

  return <div className="shrink-0 space-y-2 px-4 pb-4 sm:px-5">
    {chatTail ? createPortal(chatStatus, chatTail) : chatStatus}
    {error !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>}
    <form className="relative rounded-[14px] border border-border bg-card px-3 pt-2.5 pb-2 shadow-sm" onSubmit={submit}>
      {!busy && spanIds.length > 0 && <div className="mb-2 flex flex-wrap gap-1.5 border-b border-dashed border-border pb-2">
        {spanIds.map(id => {
          const node = nodeMap.get(id);
          return <DiagnosisNodeReference key={id} label={node?.name ?? id} kind={node?.kind}
            locate={node ? () => locateNode(id) : undefined}
            remove={() => onSpanIdsChange(spanIds.filter(span => span !== id))}
            removeLabel={t('diagnosis.fault-history.remove-reference')} disabled={busy || locked} />;
        })}
      </div>}
      <textarea ref={composer} value={busy ? '' : message} maxLength={20000} rows={2}
        aria-label={t(sessionId ? 'diagnosis.diagnosis-conversation-form.keep-asking'
          : 'diagnosis.diagnosis-conversation-form.start-a-diagnostic-conversation')}
        placeholder={t('diagnosis.fault-history.ask-with-reference')} disabled={busy || locked}
        className="min-h-11 max-h-40 w-full resize-none border-0! bg-transparent! px-0! py-0! shadow-none! text-[13.5px] leading-[1.6] outline-none"
        onChange={event => {
          setMessage(event.target.value);
          setMention(/(?:^|\s)@([^\s@]*)$/.exec(event.target.value)?.[1]);
        }} onKeyDown={event => {
          if (event.key === 'Escape') setMention(undefined);
          if (!event.nativeEvent.isComposing && event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <div className="mt-1 flex items-center gap-1 border-t border-border pt-2">
        <Button size="icon" variant="ghost" type="button" className="size-7" aria-expanded={mention !== undefined}
          aria-label={t('diagnosis.diagnosis-conversation-form.reference-span')} disabled={busy || locked || spanIds.length >= 100}
          onClick={() => setMention(value => value === undefined ? '' : undefined)}><AtSign size={14} /></Button>
        <span className="ml-auto flex flex-wrap items-center gap-1 text-[10.5px] text-foreground-muted">
          <kbd className="rounded border border-border bg-background-secondary px-1">@</kbd>{t('diagnosis.diagnosis-conversation-form.reference-span')}
          · <kbd className="rounded border border-border bg-background-secondary px-1">↵</kbd>{t('diagnosis.diagnosis-conversation-form.send')}
        </span>
        <Button size="icon" type="submit" className="ml-1 size-8 rounded-lg" disabled={busy || locked || (!message.trim() && !spanIds.length)}
          aria-label={t(busy ? 'diagnosis.diagnosis-conversation-form.diagnosing' : 'diagnosis.diagnosis-conversation-form.send')}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
        </Button>
      </div>
      {mention !== undefined && <section className="absolute inset-x-0 bottom-full z-10 mb-1.5 max-h-60 overflow-auto rounded-lg border border-border bg-card shadow-lg"
        aria-label={t('diagnosis.diagnosis-conversation-form.choose-a-span-to-reference')}>
        <div className="border-b border-border bg-background-secondary px-3 py-2 text-[10px] font-bold tracking-wide text-foreground-muted uppercase">
          {t('diagnosis.diagnosis-conversation-form.choose-a-span-to-reference')}
        </div>
        {candidates.length ? candidates.map(node => <button key={node.id} disabled={busy || locked || spanIds.length >= 100} type="button"
          onClick={() => chooseNode(node.id)} className="flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left text-xs hover:bg-primary-subtle">
          <span className="ai-badge ai-badge-b shrink-0 font-mono text-[9px]">{node.kind.toUpperCase()}</span>
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          <span className="shrink-0 font-mono text-[10px] text-foreground-muted">{formatTraceOffset(node.startTimeUnixNano, executionStart) ?? '—'}</span>
        </button>) : <p className="px-3 py-4 text-center text-xs text-foreground-muted">{t('observation.trace-timeline.no-matching-steps')}</p>}
      </section>}
    </form>
  </div>;
}

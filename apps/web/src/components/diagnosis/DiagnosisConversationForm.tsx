'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { createDiagnosisConversationApi, type DiagnosisQuestion } from '@/lib/api/diagnosis-conversation';
import { createFaultHistoryClient } from '@/lib/api/fault-history';
import { createObservationClient, errorMessage, type ObservationSpan } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';

const api = createDiagnosisConversationApi();
const traces = createObservationClient();
const sessions = createFaultHistoryClient();

export function DiagnosisConversationForm({ projectId, executionId, traceId, sessionId, onSaved }: {
  projectId: string;
  executionId: string;
  traceId?: string;
  sessionId?: string;
  onSaved: () => void;
}) {
  const { t: translate } = useI18n();
  const [message, setMessage] = useState('');
  const [spanIds, setSpanIds] = useState<string[]>([]);
  const [spans, setSpans] = useState<ObservationSpan[]>();
  const [chooseSpans, setChooseSpans] = useState(false);
  const [partial, setPartial] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [spanError, setSpanError] = useState<unknown>();
  const current = useRef<AbortController | null>(null);
  const confirmedSession = useRef<string | undefined>(undefined);
  const replay = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);

  useEffect(() => {
    if (!chooseSpans || !traceId) return;
    const controller = new AbortController();
    setSpanError(undefined);
    traces.detail(projectId, traceId, controller.signal).then(
      result => { if (!controller.signal.aborted) setSpans(result.spans); },
      failure => { if (!controller.signal.aborted) setSpanError(failure); },
    );
    return () => controller.abort();
  }, [chooseSpans, projectId, traceId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text || current.current) return;
    const controller = current.current = new AbortController();
    setBusy(true);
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
      if (replay.current?.fingerprint !== fingerprint) replay.current = { fingerprint, key: crypto.randomUUID() };
      const savedSessionId = await api.ask(projectId, question, replay.current.key, delta => {
        if (!controller.signal.aborted) setPartial(previous => previous + delta);
      }, controller.signal);
      if (controller.signal.aborted) return;
      confirmedSession.current = savedSessionId;
      replay.current = undefined;
      setMessage('');
      setSpanIds([]);
      setPartial('');
      onSaved();
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      current.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <form className="space-y-3 border-t border-border pt-4 text-sm" onSubmit={submit}>
    <label className="block space-y-2">
      <span className="font-medium">{sessionId ? translate('diagnosis.diagnosis-conversation-form.keep-asking') : translate('diagnosis.diagnosis-conversation-form.start-a-diagnostic-conversation')}</span>
      <textarea value={message} onChange={event => setMessage(event.target.value)} rows={3}
        maxLength={20000} required disabled={busy} className="block w-full rounded-md border border-input bg-background p-2" />
    </label>
    {traceId && <Button size="sm" variant="outline" type="button" aria-expanded={chooseSpans}
      disabled={busy} onClick={() => setChooseSpans(value => !value)}>
      {chooseSpans ? translate('diagnosis.diagnosis-conversation-form.collapse-span') : translate('diagnosis.diagnosis-conversation-form.reference-span')}{spanIds.length > 0 && `（${spanIds.length}）`}
    </Button>}
    {chooseSpans && <div className="max-h-52 overflow-auto">
      {spanError !== undefined ? <p role="alert" className="text-error">{errorMessage(spanError)}</p>
        : !spans ? <p role="status">{translate('diagnosis.diagnosis-conversation-form.reading-span')}</p>
          : spans.length === 0 ? <p className="text-foreground-muted">{translate('diagnosis.diagnosis-conversation-form.this-trace-has-no-spans-to-reference')}</p>
            : <fieldset className="grid gap-1" disabled={busy}>
              <legend className="sr-only">{translate('diagnosis.diagnosis-conversation-form.choose-a-span-to-reference')}</legend>
              {spans.map(span => <label key={span.spanId} className="flex items-center gap-2">
                <input type="checkbox" checked={spanIds.includes(span.spanId)}
                  disabled={spanIds.length >= 100 && !spanIds.includes(span.spanId)}
                  onChange={event => setSpanIds(event.target.checked ? [...spanIds, span.spanId] : spanIds.filter(id => id !== span.spanId))} />
                <span className="break-all">{span.name || span.spanId}</span>
              </label>)}
            </fieldset>}
    </div>}
    {partial && <div className="rounded-md border border-border bg-background-secondary p-3">
      <p className="mb-1 text-foreground-muted">{busy ? translate('diagnosis.diagnosis-conversation-form.the-diagnosis-agent-is-replying') : translate('diagnosis.diagnosis-conversation-form.diagnosis-response-received-so-far')}</p>
      <p className="whitespace-pre-wrap break-words">{partial}</p>
    </div>}
    {error !== undefined && <p role="alert" className="break-words text-error">{errorMessage(error)}</p>}
    <Button type="submit" size="sm" disabled={busy || !message.trim()}>{busy ? translate('diagnosis.diagnosis-conversation-form.diagnosing') : translate('diagnosis.diagnosis-conversation-form.send')}</Button>
  </form>;
}

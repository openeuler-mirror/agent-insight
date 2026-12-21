'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChevronDown, Clock, Globe2, Loader2, PanelRightClose, PanelRightOpen, Pencil, Plus, Send, Square, Trash2 } from 'lucide-react';
import { SkillWorkspaceTabs } from '@/components/shared/layout/SkillWorkspaceTabs';
import { composeSkillGeneratorMessage, skillGeneratorMessageLimit } from '@/lib/modules/optimization/skill-file-references';
import './skill-generator-workspace.css';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AgentInteractionCard } from '@/components/modules/diagnosis/AgentInteractionCard';
import type { AgentInteraction } from '@/lib/api/modules/foundation/agent-runtime/agent-runtime';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { createSkillWorkflowApi, type GeneratorSession, type GeneratorSessionSummary, type GeneratorSettings } from '@/lib/api/modules/optimization/skill-workflows';
import { createModelConfigClient } from '@/lib/api/modules/foundation/model-config/model-config';
import { ApiRequestError } from '@/lib/shared/errors/api-request';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { SkillGeneratorAttachments } from './SkillGeneratorAttachments';
import { CopilotMessage, copilotTranscriptClass, matchSubmittedPrompt, retryableConversationRead, type SubmittedMessage } from '@/components/modules/optimization/CopilotTranscript';
import { SkillGeneratorControls } from './SkillGeneratorControls';
import { SkillGeneratorFiles } from './SkillGeneratorFiles';
import { SkillGeneratorResizeHandle } from './SkillGeneratorResizeHandle';
import {
  SkillGeneratorRichInput, SkillGeneratorUserMessage, type SkillGeneratorDraft, type SkillGeneratorRichInputHandle,
} from './SkillGeneratorRichInput';

const api = createSkillWorkflowApi();
const library = createSkillLibraryClient();
const modelConfig = createModelConfigClient();
const emptyDraft: SkillGeneratorDraft = { body: '', references: [] };
const defaultSettings: GeneratorSettings = { modelConfigId: null, scenario: 'general', webSearchEnabled: false };

function requestKey(t: Translate) {
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16));
  if (!bytes) throw new Error(t('optimization.skillGenerator.theBrowserCannotGenerateARequestId'));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function SkillGenerator({ projectId, initialSessionId, workbenchSessionId, embedded = false, onCommitted, onRunningChange, quickActions, workbenchHistory }: {
  projectId: string;
  initialSessionId?: string;
  workbenchSessionId?: string;
  embedded?: boolean;
  onCommitted?: () => Promise<void>;
  onRunningChange?: (running: boolean) => void;
  quickActions?: (feedback: string, busy: boolean) => ReactNode;
  workbenchHistory?: ReactNode;
}) {
  const { localeTag, t } = useI18n();
  const [id, setId] = useState(initialSessionId || undefined);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const history = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const [titleInput, setTitleInput] = useState<string>();
  const [error, setError] = useState<{ error: unknown }>();
  const [message, setMessage] = useState('');
  const [submittedMessage, setSubmittedMessage] = useState<SubmittedMessage>();
  const [richDraft, setRichDraft] = useState<SkillGeneratorDraft>(emptyDraft);
  const richInput = useRef<SkillGeneratorRichInputHandle>(null);
  const [streamText, setStreamText] = useState('');
  const [streaming, setStreaming] = useState(false);
  useEffect(() => {
    onRunningChange?.(streaming);
    return () => { if (streaming) onRunningChange?.(false); };
  }, [streaming, onRunningChange]);
  const [interactions, setInteractions] = useState<AgentInteraction[]>([]);
  const [stopping, setStopping] = useState(false);
  const [stopMessage, setStopMessage] = useState('');
  const [filesDirty, setFilesDirty] = useState(false);
  const [previewOverride, setPreviewOverride] = useState<boolean>();
  const [previewRequest, setPreviewRequest] = useState(0);
  const previewButton = useRef<HTMLButtonElement>(null);
  const chatMessages = useRef<HTMLOListElement>(null);
  const [lastSession, setLastSession] = useState<GeneratorSession>();
  const [pendingSettings, setPendingSettings] = useState<{ sessionId: string; settings: GeneratorSettings }>();
  const [publication, setPublication] = useState<{ sessionId: string; name: string; version: number }>();
  const operation = useRef<AbortController>(undefined);
  const generation = useRef<{ controller: AbortController; threadId: string }>(undefined);
  const stoppingRequest = useRef<AbortController>(undefined);
  const chatKey = useRef<{ id: string; fingerprint: string; key: string }>(undefined);
  const createKey = useRef<string>(undefined);
  useEffect(() => () => {
    operation.current?.abort();
    stoppingRequest.current?.abort();
  }, []);

  const readSessions = useCallback((signal: AbortSignal) => api.sessions(projectId, signal), [projectId, refresh]);
  const sessions = useInsightRead(readSessions, !embedded);
  const listedSessions = sessions?.data?.sessions;
  const firstListed = listedSessions?.[0]?.id;
  const selected = id ?? firstListed ?? '';
  useEffect(() => {
    if (id === undefined && firstListed) setId(firstListed);
  }, [id, firstListed]);
  const draft = embedded ? { body: message.trim(), references: [] } : richDraft;
  const messageTooLong = composeSkillGeneratorMessage(draft.body, draft.references, t).length > skillGeneratorMessageLimit;

  const readModels = useCallback((signal: AbortSignal) => modelConfig.getSettings(projectId, signal), [projectId]);
  const modelSettings = useInsightRead(readModels, Boolean(selected));
  const availableModels = modelSettings?.data?.configs ?? [];
  const searchAvailable = modelSettings?.data?.searchProvider === 'tavily' && modelSettings.data.searchCredentialConfigured;
  const readSession = useCallback((signal: AbortSignal) => api.getSession(projectId, selected, signal), [projectId, selected, refresh]);
  const detail = useInsightRead(readSession, Boolean(selected));
  const session = detail?.data?.session ?? ((!detail || (embedded && retryableConversationRead(detail.error))) &&
    lastSession?.id === selected ? lastSession : undefined);
  const submission = session && submittedMessage?.sessionId === selected ? submittedMessage : undefined;
  const { messages, hasSavedReply, showSubmittedMessage } = matchSubmittedPrompt(session?.messages, submission);
  const awaitingHistory = Boolean(submission?.complete && !hasSavedReply);
  const canSend = Boolean(draft.body || draft.references.length) && !busy && !awaitingHistory &&
    !showSubmittedMessage && !messageTooLong;
  const hasFiles = Boolean(session?.files.length);
  const showFiles = !embedded && (previewOverride ?? hasFiles);
  const settings: GeneratorSettings = pendingSettings?.sessionId === selected
    ? pendingSettings.settings : session?.settings ?? defaultSettings;
  const workbenchDefaultModel = availableModels.find(model => model.id === modelSettings?.data?.activeConfigId);
  const workbenchModelId = availableModels.some(model => model.id === settings.modelConfigId)
    ? settings.modelConfigId ?? '' : workbenchDefaultModel?.id ?? '';
  const searchEnabled = Boolean(searchAvailable && settings.webSearchEnabled);
  function updateSettings(change: Partial<GeneratorSettings>) {
    setPendingSettings({ sessionId: selected, settings: { ...settings, ...change } });
  }

  useEffect(() => {
    const panel = chatMessages.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [messages.length, streamText, interactions.length, selected]);

  useEffect(() => {
    if (detail?.data) setLastSession(detail.data.session);
    if (detail?.error && !retryableConversationRead(detail.error)) {
      setLastSession(undefined);
      setSubmittedMessage(undefined);
    } else if (submission && (hasSavedReply || (detail?.data && !submission.complete && submission.refresh !== refresh))) {
      setSubmittedMessage(current => current === submission ? undefined : current);
    }
  }, [detail, hasSavedReply, refresh, submission]);

  useEffect(() => {
    if (!historyOpen) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !history.current?.contains(event.target)) setHistoryOpen(false);
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [historyOpen]);

  const act = useCallback(async (run: (signal: AbortSignal) => Promise<void>, refreshSession = true) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      await run(controller.signal);
      if (!controller.signal.aborted && refreshSession) setRefresh(value => value + 1);
    } catch (error) {
      if (!controller.signal.aborted) setError({ error });
    } finally {
      if (operation.current === controller) operation.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);

  function closeHistory() {
    setHistoryOpen(false);
    historyButton.current?.focus();
  }

  function openSession(nextId: string) {
    richInput.current?.clear();
    setId(nextId);
    setMessage('');
    setSubmittedMessage(undefined);
    setStreamText('');
    setStopMessage('');
    setTitleInput(undefined);
    setError(undefined);
    setFilesDirty(false);
    setPreviewOverride(undefined);
  }

  function selectSession(nextId: string) {
    if (nextId !== selected) {
      if (filesDirty && !window.confirm(t('optimization.skillGenerator.thisFileHasUnsavedChangesDiscardThemAnd2'))) return;
      openSession(nextId);
    }
    closeHistory();
  }

  function create() {
    if (filesDirty && !window.confirm(t('optimization.skillGenerator.thisFileHasUnsavedChangesDiscardThemAnd'))) return;
    setHistoryOpen(false);
    void act(async signal => {
      createKey.current ??= requestKey(t);
      const data = await api.createSession(projectId, t('optimization.skillGenerator.newSession'), createKey.current, signal);
      createKey.current = undefined;
      if (!signal.aborted) openSession(data.session.id);
    });
  }

  function rename() {
    const title = titleInput?.trim();
    setTitleInput(undefined);
    if (!title || title === session?.title || busy) return;
    void act(async signal => { await api.renameSession(projectId, selected, title, signal); });
  }

  function remove(item: GeneratorSessionSummary) {
    if (!window.confirm(t('optimization.skillGenerator.deleteHistoryConfirmation', { title: item.title }))) return;
    void act(async signal => {
      await api.deleteSession(projectId, item.id, signal);
      if (signal.aborted) return;
      if (item.id === selected) openSession(listedSessions?.find(entry => entry.id !== item.id)?.id ?? '');
      else if (!id) setId(selected);
    });
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitted = embedded ? draft : richInput.current?.read() ?? emptyDraft;
    const text = composeSkillGeneratorMessage(submitted.body, submitted.references, t);
    if (busy || showSubmittedMessage || awaitingHistory || !session || !text || text.length > skillGeneratorMessageLimit) return;
    const submittedSettings: GeneratorSettings = {
      modelConfigId: embedded ? workbenchModelId || null
        : availableModels.some(config => config.id === settings.modelConfigId) ? settings.modelConfigId : null,
      scenario: settings.scenario,
      webSearchEnabled: searchAvailable && settings.webSearchEnabled,
    };
    const fingerprint = JSON.stringify([text, submittedSettings]);
    void act(async signal => {
      const controller = operation.current;
      if (!controller) return;
      const running = { controller, threadId: session.id };
      generation.current = running;
      if (embedded) setSubmittedMessage({ sessionId: session.id, content: text, refresh,
        previousIds: new Set(session.messages.map(item => item.id)) });
      setStreaming(true);
      setStopMessage('');
      setStreamText('');
      setInteractions([]);
      let completed = false;
      try {
        if (!chatKey.current || chatKey.current.id !== selected || chatKey.current.fingerprint !== fingerprint) {
          chatKey.current = { id: selected, fingerprint, key: requestKey(t) };
        }
        const terminal = await api.chat(projectId, running.threadId, text, chatKey.current.key, delta => {
          if (!signal.aborted) setStreamText(value => value + delta);
        }, signal, event => {
          if (signal.aborted) return;
          if (event.kind === 'resolved') clearRequest(event.requestId);
          else setInteractions(value => [...value.filter(item => item.requestId !== event.requestId), event]);
        }, submittedSettings);
        chatKey.current = undefined;
        if (signal.aborted) return;
        setPendingSettings(undefined);
        if (embedded) setRefresh(value => value + 1);
        if (terminal === 'cancelled') {
          setStopMessage(t('optimization.skillGenerator.generationStopped'));
        } else {
          completed = true;
          setMessage('');
          richInput.current?.clear();
          setPreviewOverride(undefined);
          if (embedded) {
            setSubmittedMessage(current => current && { ...current, complete: true });
            setStreaming(false);
            setStreamText('');
            setInteractions([]);
          }
          await onCommitted?.();
        }
        setStreamText('');
      } catch (error) {
        // A confirmed truncation is terminal. Reusing its key would replay the failed run after a limit change.
        if (!signal.aborted && error instanceof ApiRequestError && error.details.code === 'MODEL_COMPLETION_TRUNCATED') {
          chatKey.current = undefined;
        }
        if (!signal.aborted && !completed) setSubmittedMessage(undefined);
        throw error;
      } finally {
        if (generation.current === running) {
          generation.current = undefined;
          if (!signal.aborted) { setStreaming(false); setInteractions([]); }
        }
      }
    }, !embedded);
  }

  function clearRequest(id: string) { setInteractions(value => value.filter(item => item.requestId !== id)); }

  async function stop() {
    const running = generation.current;
    if (!running || stoppingRequest.current) return;
    const controller = new AbortController();
    stoppingRequest.current = controller;
    setStopping(true);
    setError(undefined);
    try {
      const result = await api.stopChat(projectId, running.threadId, controller.signal);
      if (controller.signal.aborted || generation.current !== running) return;
      if (!result.cancelled) {
        setStopMessage(t('optimization.skillGenerator.noGenerationTaskIsRunning'));
        return;
      }
      generation.current = undefined;
      running.controller.abort();
      chatKey.current = undefined;
      setStreaming(false);
      setInteractions([]);
      setBusy(false);
      setStreamText('');
      setStopMessage(t('optimization.skillGenerator.stopRequestSent'));
      setRefresh(value => value + 1);
    } catch (error) {
      if (!controller.signal.aborted) setError({ error });
    } finally {
      stoppingRequest.current = undefined;
      if (!controller.signal.aborted) setStopping(false);
    }
  }

  return (
    <>
      {!embedded && <WorkspaceTopBar title={t('nav.skillGenerator')} actions={<>
        {workbenchSessionId && <Button asChild variant="outline" size="sm">
          <Link href={`/skill-workbench?${new URLSearchParams({ sessionId: workbenchSessionId })}`}>{t('optimization.skillGenerator.backToWorkbench')}</Link>
        </Button>}
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          <Button ref={previewButton} variant="outline" size="sm" disabled={!showFiles && !hasFiles} aria-pressed={showFiles}
            title={t(!showFiles && !hasFiles ? 'optimization.skillGenerator.noFilesToPreview' : showFiles ? 'optimization.skillGenerator.closePreview' : 'optimization.skillGenerator.openPreview')}
            onClick={() => {
              setPreviewOverride(!showFiles);
              if (!showFiles) setPreviewRequest(value => value + 1);
            }}>
            {showFiles ? <PanelRightClose size={14} aria-hidden /> : <PanelRightOpen size={14} aria-hidden />}
            {t(showFiles ? 'optimization.skillGenerator.closePreview' : 'optimization.skillGenerator.openPreview')}
          </Button>
          <Button variant="outline" size="sm" disabled={busy || !sessions?.data} onClick={create}>
            <Plus size={14} aria-hidden />{t('optimization.skillGenerator.startNewSession')}
          </Button>
          <div className="relative" ref={history} onKeyDown={event => {
            if (event.key === 'Escape' && historyOpen) {
              event.stopPropagation();
              closeHistory();
            }
          }}>
            <Button ref={historyButton} variant="outline" size="sm" aria-expanded={historyOpen}
              aria-controls="generator-history" onClick={() => setHistoryOpen(open => !open)}>
              <Clock size={14} aria-hidden />{t('optimization.skillGenerator.history')}<ChevronDown size={12} aria-hidden />
            </Button>
            <div id="generator-history" hidden={!historyOpen}
              className="absolute right-0 z-10 mt-2 max-h-80 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-lg">
              <InsightReadState state={sessions} loading={t('optimization.skillGenerator.loadingGenerationSessions')} />
              {sessions?.error !== undefined && <Button variant="outline" size="sm" disabled={busy}
                onClick={() => setRefresh(value => value + 1)}>{t('platform.clientInventory.refresh')}</Button>}
              {listedSessions?.length === 0 && <p className="px-3 py-2 text-sm text-foreground-muted">{t('optimization.skillGenerator.noGenerationSessionsYet')}</p>}
              {!!listedSessions?.length && <ul className="space-y-0.5">{listedSessions.map(item => (
                <li key={item.id} className={'flex items-center rounded-md hover:bg-background-secondary ' + (item.id === selected ? 'bg-primary-subtle' : '')}>
                  <button type="button" disabled={busy} aria-current={item.id === selected ? 'true' : undefined}
                    title={item.title} className="min-w-0 flex-1 rounded-md px-3 py-1.5 text-left" onClick={() => selectSession(item.id)}>
                    <span className="block truncate text-sm font-medium">{item.title}</span>
                    <time className="block text-xs text-foreground-muted" dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString(localeTag)}</time>
                  </button>
                  <Button variant="ghost" size="icon" className="mr-1 size-7 shrink-0 hover:text-error" disabled={busy}
                    aria-label={t('optimization.skillGenerator.deleteHistoryEntry', { title: item.title })}
                    onClick={() => remove(item)}><Trash2 size={14} aria-hidden /></Button>
                </li>
              ))}</ul>}
            </div>
          </div>
        </div>
      </>} />}
      {!embedded && <SkillWorkspaceTabs />}
      <div className={embedded ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'flex min-w-0 flex-1 flex-col gap-3'}>
      {!embedded && <InsightReadState state={sessions} loading={t('optimization.skillGenerator.loadingGenerationSessions')} />}
      {error && <InsightReadState state={error} loading="" />}
      {sessions?.data && !selected && <p className="p-4 text-sm text-foreground-muted">{t('optimization.skillGenerator.noGenerationSessionsYet')}</p>}
      {selected && (!embedded || !session || Boolean(detail?.error)) && <InsightReadState state={detail} loading={t('optimization.skillGenerator.loadingSessionContent')} />}
      {embedded && (retryableConversationRead(detail?.error) || (awaitingHistory && detail?.data)) &&
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setRefresh(value => value + 1)}>
          {t('optimization.skillGenerator.reloadConversation')}
        </Button>}
      {session && <>
        <div ref={workspace} className={embedded ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'skill-generator-container ' + (showFiles ? 'ide-open' : 'ide-closed')}>
          <section className={embedded ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'skill-generator-panel chat-panel'}>
            {!embedded && <header className="panel-header min-h-12 px-4 text-sm">
              {titleInput !== undefined ? <form className="min-w-0 flex-1" onSubmit={event => { event.preventDefault(); rename(); }}>
                  <Input autoFocus aria-label={t('optimization.skillGenerator.sessionName')} value={titleInput} maxLength={120}
                    onChange={event => setTitleInput(event.target.value)} onBlur={rename} onKeyDown={event => {
                      if (event.key === 'Escape') setTitleInput(undefined);
                    }} />
                </form> : <h2 className="min-w-0">
                  <button type="button" title={t('optimization.skillGenerator.sessionName')} disabled={busy}
                    className="group flex max-w-full items-center gap-1.5 text-left font-semibold" onClick={() => setTitleInput(session.title)}>
                    <span className="truncate">{session.title || t('optimization.skillGenerator.conversation')}</span>
                    <Pencil className="shrink-0 text-foreground-muted group-hover:text-primary" size={12} aria-hidden />
                  </button>
                </h2>}
            </header>}
            <ol className={embedded ? copilotTranscriptClass : 'chat-messages max-h-[55dvh]'}
              ref={chatMessages} aria-label={t('optimization.skillGenerator.conversation')}>
              {embedded && workbenchHistory && <li>{workbenchHistory}</li>}
              {messages.length ? messages.map(item => embedded
                ? <CopilotMessage key={item.id} role={item.role} content={item.content}
                    agentLabel={t('optimization.skillGenerator.skillGenerationAssistant')} />
                : <li key={item.id} className={'message-bubble ' + (item.role === 'user' ? 'message-user whitespace-pre-wrap' : 'message-agent')}
                    aria-label={t(item.role === 'user' ? 'optimization.skillGenerator.you' : 'optimization.skillGenerator.skillGenerationAssistant')}>
                    {item.role === 'user' ? <SkillGeneratorUserMessage content={item.content} /> :
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.content}</ReactMarkdown>}
                  </li>) : embedded ? <li className="rounded-lg bg-background-secondary px-3 py-3 text-xs leading-5 text-foreground-secondary">
                <b className="text-foreground">{t('optimization.skillGenerator.workbenchGreeting')}</b>
                <br />{t('optimization.skillGenerator.workbenchGreetingHelp')}
              </li> : <li className="text-sm text-foreground-muted">{t('optimization.skillGenerator.sendAMessageToStartGenerating')}</li>}
              {embedded && streaming ? <CopilotMessage role="agent" content={streamText} streaming /> : streamText && <li className="message-bubble message-agent"><ReactMarkdown remarkPlugins={[remarkGfm]}>{streamText}</ReactMarkdown></li>}
              {embedded && interactions.map(item => <li key={item.requestId}>
                <AgentInteractionCard projectId={projectId} scope={{ kind: 'generator', sessionId: session.id }}
                  interaction={item} onSent={clearRequest} />
              </li>)}
            </ol>
            <div className={embedded ? 'shrink-0 space-y-2' : 'chat-input-area space-y-2'}>
              {!embedded && interactions.map(item => <AgentInteractionCard key={item.requestId} projectId={projectId}
                scope={{ kind: 'generator', sessionId: session.id }} interaction={item} onSent={clearRequest} />)}
              {stopMessage && <p className="text-sm text-foreground-muted" role="status">{stopMessage}</p>}
              {awaitingHistory && <p className="text-sm text-foreground-muted" role="status">{t('optimization.skillGenerator.awaitingConversation')}</p>}
              {quickActions?.(message, busy)}
              <form onSubmit={send} className="space-y-2">
                {embedded ? <SkillGeneratorAttachments key={session.id} projectId={projectId} threadId={session.id} busy={busy} act={act}
                  workbenchToolbar={<>
                    <select aria-label={t('optimization.skillGenerator.modelLabel')} title={t('optimization.skillGenerator.modelLabel')}
                      value={workbenchModelId} disabled={busy}
                      className="h-7 min-w-0 max-w-28 rounded border border-border bg-background px-1 text-[10px] text-foreground"
                      onChange={event => updateSettings({ modelConfigId: event.target.value || null })}>
                      {!workbenchDefaultModel && <option value="">{t('optimization.skillGenerator.defaultModelLabel')}</option>}
                      {availableModels.map(config => <option key={config.id} value={config.id}>{config.name}</option>)}
                    </select>
                    <select aria-label={t('optimization.skillGenerator.scenarioLabel')} title={t('optimization.skillGenerator.scenarioLabel')}
                      value={settings.scenario} disabled={busy} className="h-7 rounded border border-border bg-background px-1 text-[10px] text-foreground"
                      onChange={event => updateSettings({ scenario: event.target.value === 'ops' ? 'ops' : 'general' })}>
                      <option value="general">{t('optimization.skillGenerator.workbenchGeneral')}</option>
                      <option value="ops">{t('optimization.skillGenerator.workbenchOps')}</option>
                    </select>
                    <Button type="button" size="icon" variant="outline" className="size-7 shrink-0 rounded aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary"
                      aria-label={t('optimization.skillGenerator.webSearch')} aria-pressed={searchEnabled}
                      title={t(!searchAvailable ? 'optimization.skillGenerator.configureTavily' : searchEnabled ? 'optimization.skillGenerator.disableSearch' : 'optimization.skillGenerator.enableSearch')}
                      disabled={busy || !searchAvailable} onClick={() => updateSettings({ webSearchEnabled: !searchEnabled })}>
                      <Globe2 className="size-3.5" aria-hidden />
                    </Button>
                    <span className="flex-1" />
                    {streaming ? <>
                      <span role="status" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-[10px] text-foreground-muted">
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />{t('optimization.skillGenerator.generating')}
                      </span>
                      <Button type="button" size="icon" variant="outline" className="size-8" disabled={stopping}
                        title={t('optimization.skillGenerator.stopGeneration')} onClick={() => void stop()}>
                        <Square className="size-3.5 fill-current" aria-hidden />
                        <span className="sr-only">{t('optimization.skillGenerator.stopGeneration')}</span>
                      </Button>
                    </> : <Button type="submit" size="icon" className="size-8" title={t('optimization.skillGenerator.send')} disabled={!canSend}>
                      <Send className="size-3.5" aria-hidden /><span className="sr-only">{t('optimization.skillGenerator.send')}</span>
                    </Button>}
                  </>}>
                  <textarea rows={3} placeholder={t('optimization.skillGenerator.workbenchPlaceholder')}
                    aria-label={t('optimization.skillGenerator.message')} maxLength={skillGeneratorMessageLimit}
                    className="w-full resize-none bg-transparent px-1 text-xs leading-5 text-foreground outline-none placeholder:text-foreground-muted disabled:opacity-60"
                    onChange={event => setMessage(event.target.value)} disabled={busy} value={streaming ? '' : message} aria-invalid={messageTooLong} />
                </SkillGeneratorAttachments> : <>
                  <SkillGeneratorResizeHandle workspace={workspace} panel="chatInputHeight" label={t('optimization.skillGenerator.resizeMessageInput')} />
                  <SkillGeneratorControls models={availableModels} settings={settings} searchAvailable={searchAvailable} busy={busy} onChange={updateSettings} />
                  <SkillGeneratorAttachments key={session.id} projectId={projectId} threadId={session.id} busy={busy} act={act}>
                    <SkillGeneratorRichInput ref={richInput} disabled={busy} invalid={messageTooLong} onChange={setRichDraft} />
                    {streaming ? <Button type="button" size="icon" variant="ghost" disabled={stopping}
                      className="size-8 shrink-0 text-primary" title={t('optimization.skillGenerator.stopGeneration')}
                      onClick={() => void stop()}><Square className="size-4 fill-current" aria-hidden />
                      <span className="sr-only">{t('optimization.skillGenerator.stopGeneration')}</span>
                    </Button> : <Button type="submit" size="icon" variant="ghost"
                      className="size-8 shrink-0 text-primary" title={t('optimization.skillGenerator.send')}
                      disabled={!canSend}>
                      <Send className="size-4" aria-hidden /><span className="sr-only">{t('optimization.skillGenerator.send')}</span>
                    </Button>}
                  </SkillGeneratorAttachments>
                </>}
                {messageTooLong && <p role="alert" className="text-xs text-error">{t('optimization.parity.referenceMessageTooLong')}</p>}
              </form>
            </div>
          </section>
          {showFiles && <SkillGeneratorResizeHandle workspace={workspace} panel="chatPanelWidth" label={t('optimization.skillGenerator.resizeChat')} />}
          {!embedded && (hasFiles || showFiles) && <section hidden={!showFiles} className="skill-generator-panel skill-generator-ide-box" aria-label={t('optimization.skillGenerator.generatedFiles')} style={showFiles ? undefined : { display: 'none' }}>
            <SkillGeneratorFiles key={session.id} projectId={projectId} threadId={session.id}
              title={session.title} files={session.files} previewRequest={previewRequest} busy={busy} act={act}
              onPublish={async signal => {
                const published = await library.publishGenerated(projectId, session.id, signal);
                if (!signal.aborted) setPublication({ sessionId: session.id, ...published });
              }}
              published={publication?.sessionId === session.id && <p role="status" className="px-4 pt-2 text-sm">{t('optimization.skillCandidateRecords.published') + ' '}<Link className="font-medium text-primary hover:underline"
                  href={`/skill-detail?${new URLSearchParams({ name: publication.name, version: String(publication.version) })}`}>
                  {publication.name} · v{publication.version}
                </Link>
              </p>}
              onClose={() => { setPreviewOverride(false); previewButton.current?.focus(); }}
              onRefresh={() => setRefresh(value => value + 1)} onDirtyChange={setFilesDirty} onReference={reference => richInput.current?.insert(reference)}
              resizeHandle={<SkillGeneratorResizeHandle workspace={workspace} panel="fileTreeWidth" label={t('optimization.skillGenerator.resizeFileTree')} />} />
          </section>}
        </div>
      </>}
      </div>
    </>
  );
}

'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FileText, PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { SkillWorkspaceTabs } from '@/components/skills/SkillWorkspaceTabs';
import { composeSkillGeneratorMessage, skillGeneratorMessageLimit, skillFileReferenceLines, type SkillFileReference } from '@/lib/optimization/skill-file-references';
import './skill-generator-workspace.css';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AgentInteractionCard } from '@/components/diagnosis/AgentInteractionCard';
import type { AgentInteraction } from '@/lib/api/agent-runtime';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/evaluation/InsightReadState';
import { createSkillWorkflowApi, type GeneratorSession, type GeneratorSettings } from '@/lib/api/skill-workflows';
import { createModelConfigClient } from '@/lib/api/model-config';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import { SkillGeneratorAttachments } from './SkillGeneratorAttachments';
import { SkillGeneratorFiles } from './SkillGeneratorFiles';

const api = createSkillWorkflowApi();
const library = createSkillLibraryClient();
const modelConfig = createModelConfigClient();
const defaultSettings: GeneratorSettings = { modelConfigId: null, scenario: 'general', webSearchEnabled: false };

function requestKey(t: Translate) {
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16));
  if (!bytes) throw new Error(t('optimization.skillGenerator.theBrowserCannotGenerateARequestId'));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function SkillGenerator({ projectId, initialSessionId, workbenchSessionId, embedded = false }: {
  projectId: string;
  initialSessionId?: string;
  workbenchSessionId?: string;
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const [id, setId] = useState(initialSessionId ?? '');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<{ error: unknown }>();
  const [message, setMessage] = useState('');
  const [fileReferences, setFileReferences] = useState<{ sessionId: string; refs: SkillFileReference[] }>();
  const chatInput = useRef<HTMLTextAreaElement>(null);
  const [streamText, setStreamText] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [interactions, setInteractions] = useState<AgentInteraction[]>([]);
  const [stopping, setStopping] = useState(false);
  const [stopMessage, setStopMessage] = useState('');
  const [filesDirty, setFilesDirty] = useState(false);
  const [showFiles, setShowFiles] = useState(true);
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
  const selected = id || listedSessions?.[0]?.id || '';
  const references = fileReferences?.sessionId === selected ? fileReferences.refs : [];
  const composedMessage = composeSkillGeneratorMessage(message.trim(), references, t);
  const messageTooLong = composedMessage.length > skillGeneratorMessageLimit;

  function addReference(ref: SkillFileReference) {
    setFileReferences(current => {
      const refs = current?.sessionId === selected ? current.refs : [];
      return refs.some(item => item.path === ref.path && item.start === ref.start && item.end === ref.end && item.text === ref.text)
        ? current : { sessionId: selected, refs: [...refs, ref] };
    });
    chatInput.current?.focus();
  }

  const readModels = useCallback((signal: AbortSignal) => modelConfig.getSettings(projectId, signal), [projectId]);
  const modelSettings = useInsightRead(readModels, Boolean(selected));
  const availableModels = modelSettings?.data?.configs ?? [];
  const searchAvailable = modelSettings?.data?.searchProvider === 'tavily' && modelSettings.data.searchCredentialConfigured;
  const readSession = useCallback((signal: AbortSignal) => api.getSession(projectId, selected, signal), [projectId, selected, refresh]);
  const detail = useInsightRead(readSession, Boolean(selected));
  const session = detail?.data?.session ?? (detail === undefined && lastSession?.id === selected ? lastSession : undefined);
  const settings: GeneratorSettings = pendingSettings?.sessionId === selected
    ? pendingSettings.settings : session?.settings ?? defaultSettings;
  function updateSettings(change: Partial<GeneratorSettings>) {
    setPendingSettings({ sessionId: selected, settings: { ...settings, ...change } });
  }

  useEffect(() => {
    const panel = chatMessages.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [session?.messages.length, streamText, selected]);

  useEffect(() => {
    if (detail?.data) setLastSession(detail.data.session);
  }, [detail]);

  async function act(run: (signal: AbortSignal) => Promise<void>, refreshSession = true) {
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
  }

  function create() {
    if (filesDirty && !window.confirm(t('optimization.skillGenerator.thisFileHasUnsavedChangesDiscardThemAnd'))) return;
    void act(async signal => {
      createKey.current ??= requestKey(t);
      const data = await api.createSession(projectId, t('optimization.skillGenerator.newSession'), createKey.current, signal);
      createKey.current = undefined;
      if (signal.aborted) return;
      setId(data.session.id);
      setMessage('');
      setStreamText('');
      setConfirmDelete(false);
      setFilesDirty(false);
    });
  }

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get('title') ?? '').trim();
    if (!title || title === session?.title) return;
    void act(async signal => { await api.renameSession(projectId, selected, title, signal); });
  }

  function remove() {
    void act(async signal => {
      await api.deleteSession(projectId, selected, signal);
      if (signal.aborted) return;
      setConfirmDelete(false);
      setMessage('');
      setStreamText('');
      setId('');
      setFilesDirty(false);
    });
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!message.trim() || !session || messageTooLong) return;
    const text = composedMessage;
    const submittedSettings: GeneratorSettings = {
      modelConfigId: availableModels.some(config => config.id === settings.modelConfigId) ? settings.modelConfigId : null,
      scenario: settings.scenario,
      webSearchEnabled: searchAvailable && settings.webSearchEnabled,
    };
    const fingerprint = JSON.stringify([text, submittedSettings]);
    void act(async signal => {
      const controller = operation.current;
      if (!controller) return;
      const running = { controller, threadId: session.id };
      generation.current = running;
      setStreaming(true);
      setStopMessage('');
      setStreamText('');
      setInteractions([]);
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
        if (terminal === 'cancelled') setStopMessage(t('optimization.skillGenerator.generationStopped'));
        else {
          setMessage('');
          setFileReferences(undefined);
        }
        setStreamText('');
      } finally {
        if (generation.current === running) {
          generation.current = undefined;
          if (!signal.aborted) { setStreaming(false); setInteractions([]); }
        }
      }
    });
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
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setRefresh(value => value + 1)}>{t('platform.clientInventory.refresh')}</Button>
        <Button size="sm" disabled={busy || !sessions?.data} onClick={create}>{t('optimization.skillGenerator.startNewSession')}</Button>
      </>} />}
      {!embedded && <SkillWorkspaceTabs />}
      <div className={embedded ? 'space-y-3' : 'flex min-w-0 flex-1 flex-col gap-3'}>
      {!embedded && <InsightReadState state={sessions} loading={t('optimization.skillGenerator.loadingGenerationSessions')} />}
      {error && <InsightReadState state={error} loading="" />}
      {sessions?.data && !selected && <p className="text-sm text-foreground-muted">{t('optimization.skillGenerator.noGenerationSessionsYet')}</p>}
      {selected && <>
        {!embedded && <label className="mx-4 mt-3 grid max-w-md gap-1 text-sm">{t('optimization.skillGenerator.generationSession')}<select className={insightSelectClass} disabled={busy} value={selected} onChange={event => {
            if (filesDirty && !window.confirm(t('optimization.skillGenerator.thisFileHasUnsavedChangesDiscardThemAnd2'))) return;
            setId(event.target.value);
            setMessage('');
            setStreamText('');
            setStopMessage('');
            setConfirmDelete(false);
            setError(undefined);
            setFilesDirty(false);
          }}>
            {!listedSessions?.some(item => item.id === selected) && <option value={selected}>{session?.title || t('optimization.skillGenerator.currentSession')}</option>}
            {listedSessions?.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>}
        <InsightReadState state={detail} loading={t('optimization.skillGenerator.loadingSessionContent')} />
      </>}
      {session && <>
        {!embedded && <form key={session.id + ':' + session.title} onSubmit={rename} className="mx-4 flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-sm">{t('optimization.skillGenerator.sessionName')}<Input name="title" defaultValue={session.title} maxLength={120} disabled={busy} required /></label>
          <Button variant="outline" size="sm" type="submit" disabled={busy}>{t('optimization.skillGenerator.saveName')}</Button>
          <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>{t('optimization.skillGenerator.deleteSession')}</Button>
        </form>}
        {confirmDelete && <section className="mx-4 space-y-2 rounded-md border border-border p-3 text-sm" aria-label={t('optimization.skillGenerator.confirmGenerationSessionDeletion')}>
          <p>{t('optimization.skillGenerator.deleteThisSessionAndItsMessagesAndFiles')}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={remove}>{t('optimization.skillGenerator.confirmDeletion')}</Button>
          </div>
        </section>}
        <div className={'skill-generator-container ' + (!embedded && showFiles ? 'ide-open' : 'ide-closed')}>
          <section className="skill-generator-panel chat-panel">
            <header className="panel-header min-h-12 px-4 text-sm">
              <h2 className="min-w-0 truncate font-semibold">{session.title || t('optimization.skillGenerator.conversation')}</h2>
              {!embedded && <Button type="button" size="icon" variant="ghost" aria-pressed={showFiles}
                aria-label={t('optimization.skillGenerator.generatedFiles')} onClick={() => setShowFiles(value => !value)}>
                {showFiles ? <PanelRightClose size={16} aria-hidden /> : <PanelRightOpen size={16} aria-hidden />}
              </Button>}
            </header>
            <ol className="chat-messages max-h-[55dvh]" ref={chatMessages} aria-label={t('optimization.skillGenerator.conversation')}>
              {session.messages.length ? session.messages.map(item => <li key={item.id}
                className={'message-bubble ' + (item.role === 'user' ? 'message-user whitespace-pre-wrap' : 'message-agent')}
                aria-label={item.role === 'user' ? t('optimization.skillGenerator.you') : t('optimization.skillGenerator.skillGenerationAssistant')}>
                {item.role === 'user' ? item.content : <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.content}</ReactMarkdown>}
              </li>) : <li className="text-sm text-foreground-muted">{t('optimization.skillGenerator.sendAMessageToStartGenerating')}</li>}
              {streamText && <li className="message-bubble message-agent"><ReactMarkdown remarkPlugins={[remarkGfm]}>{streamText}</ReactMarkdown></li>}
            </ol>
            <div className="chat-input-area space-y-2">
              {interactions.map(item => <AgentInteractionCard key={item.requestId} projectId={projectId}
                scope={{ kind: 'generator', sessionId: session.id }} interaction={item} onSent={clearRequest} />)}
              {stopMessage && <p className="text-sm text-foreground-muted" role="status">{stopMessage}</p>}
              <SkillGeneratorAttachments key={session.id} projectId={projectId} threadId={session.id} busy={busy} act={act} />
              <form onSubmit={send} className="space-y-2">
                <fieldset className="grid gap-2 sm:grid-cols-2" disabled={busy}>
                  <label className="grid gap-1 text-sm">{t('optimization.skillGenerator.conversationModel')}
                    <select className={insightSelectClass}
                      value={availableModels.some(config => config.id === settings.modelConfigId) ? settings.modelConfigId ?? '' : ''}
                      onChange={event => updateSettings({ modelConfigId: event.target.value || null })}>
                      <option value="">{t('optimization.skillGenerator.projectDefaultModel')}</option>
                      {availableModels.map(config => <option key={config.id} value={config.id}>{config.name} · {config.model}</option>)}
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm">{t('optimization.skillGenerator.conversationScenario')}
                    <select className={insightSelectClass} value={settings.scenario}
                      onChange={event => updateSettings({ scenario: event.target.value === 'ops' ? 'ops' : 'general' })}>
                      <option value="general">{t('optimization.skillGenerator.generalScenario')}</option>
                      <option value="ops">{t('optimization.skillGenerator.operationsScenario')}</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={searchAvailable && settings.webSearchEnabled} disabled={!searchAvailable}
                      onChange={event => updateSettings({ webSearchEnabled: event.target.checked })} />
                    {t('optimization.skillGenerator.webSearch')}
                  </label>
                  {!searchAvailable && <p className="text-sm text-foreground-muted">{t('optimization.skillGenerator.configureTavily')}</p>}
                </fieldset>
                {references.length > 0 && <ul className="flex flex-wrap gap-1.5">
                  {references.map((ref, index) => <li key={index} className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-background-secondary px-1.5 py-1 text-xs">
                    <FileText size={13} className="shrink-0" aria-hidden />
                    <span className="truncate" title={ref.path}>{ref.path.split('/').at(-1)} · {skillFileReferenceLines(ref, t)}</span>
                    <button type="button" onClick={() => setFileReferences({ sessionId: selected, refs: references.filter((_, position) => position !== index) })}
                      aria-label={t('optimization.parity.removeReference')} title={t('optimization.parity.removeReference')} disabled={busy} className="p-0.5 text-foreground-muted hover:text-error">
                      <X size={13} aria-hidden />
                    </button>
                  </li>)}
                </ul>}
                <label className="grid gap-1 text-sm">{t('optimization.skillGenerator.message')}
                  <textarea ref={chatInput} className="min-h-20 rounded-md border border-border bg-background p-2" maxLength={skillGeneratorMessageLimit} required
                    onChange={event => setMessage(event.target.value)} disabled={busy} value={message} aria-invalid={messageTooLong} />
                </label>
                {messageTooLong && <p role="alert" className="text-xs text-error">{t('optimization.parity.referenceMessageTooLong')}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={busy || !message.trim() || messageTooLong}>{streaming ? t('optimization.skillGenerator.generating') : t('optimization.skillGenerator.send')}</Button>
                  {streaming && <Button type="button" size="sm" variant="outline" disabled={stopping}
                    onClick={() => void stop()}>{stopping ? t('optimization.skillGenerator.stopping') : t('optimization.skillGenerator.stopGeneration')}</Button>}
                </div>
              </form>
            </div>
          </section>
          {!embedded && <section hidden={!showFiles} className="skill-generator-panel skill-generator-ide-box" style={showFiles ? undefined : { display: 'none' }}>
            <div className="panel-header min-h-12 px-4">
              <h2 className="font-semibold">{t('optimization.skillGenerator.generatedFiles')}</h2>
              {session.files.some(file => file.path.split('/').at(-1) === 'SKILL.md') &&
                <Button size="sm" disabled={busy} onClick={() => void act(async signal => {
                  const published = await library.publishGenerated(projectId, session.id, signal);
                  if (!signal.aborted) setPublication({ sessionId: session.id, ...published });
                })}>{t('optimization.skillGenerator.publishToSkillLibrary')}</Button>}
            </div>
            {publication?.sessionId === session.id && <p role="status" className="px-4 pt-2 text-sm">{t('optimization.skillCandidateRecords.published') + ' '}<Link className="font-medium text-primary hover:underline"
                href={`/skill-detail?${new URLSearchParams({ name: publication.name, version: String(publication.version) })}`}>
                {publication.name} · v{publication.version}
              </Link>
            </p>}
            <SkillGeneratorFiles key={session.id} projectId={projectId} threadId={session.id}
              title={session.title} revision={refresh} busy={busy} act={act} onDirtyChange={setFilesDirty} onReference={addReference} />
          </section>}
        </div>
      </>}
      </div>
    </>
  );
}

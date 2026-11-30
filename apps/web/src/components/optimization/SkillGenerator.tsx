'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AgentInteractionCard } from '@/components/diagnosis/AgentInteractionCard';
import type { AgentInteraction } from '@/lib/api/agent-runtime';
import { PageHeader } from '@/components/shell/PageContainer';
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

export function SkillGenerator({ projectId, initialSessionId, workbenchSessionId }: {
  projectId: string;
  initialSessionId?: string;
  workbenchSessionId?: string;
}) {
  const { t } = useI18n();
  const [id, setId] = useState(initialSessionId ?? '');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<{ error: unknown }>();
  const [message, setMessage] = useState('');
  const [streamText, setStreamText] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [interactions, setInteractions] = useState<AgentInteraction[]>([]);
  const [stopping, setStopping] = useState(false);
  const [stopMessage, setStopMessage] = useState('');
  const [filesDirty, setFilesDirty] = useState(false);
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
  const sessions = useInsightRead(readSessions);
  const listedSessions = sessions?.data?.sessions;
  const selected = id || listedSessions?.[0]?.id || '';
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
    const text = message.trim();
    if (!text || !session) return;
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
        else setMessage('');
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
      <PageHeader title={t('optimization.skillGenerator.skillGeneration')} actions={<>
        {workbenchSessionId && <Button asChild variant="outline" size="sm">
          <Link href={`/skill-workbench?${new URLSearchParams({ sessionId: workbenchSessionId })}`}>{t('optimization.skillGenerator.backToWorkbench')}</Link>
        </Button>}
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setRefresh(value => value + 1)}>{t('platform.clientInventory.refresh')}</Button>
        <Button size="sm" disabled={busy || !sessions?.data} onClick={create}>{t('optimization.skillGenerator.startNewSession')}</Button>
      </>} />
      <InsightReadState state={sessions} loading={t('optimization.skillGenerator.loadingGenerationSessions')} />
      {error && <InsightReadState state={error} loading="" />}
      {sessions?.data && !selected && <p className="text-sm text-foreground-muted">{t('optimization.skillGenerator.noGenerationSessionsYet')}</p>}
      {selected && <>
        <label className="mb-3 grid max-w-md gap-1 text-sm">{t('optimization.skillGenerator.generationSession')}<select className={insightSelectClass} disabled={busy} value={selected} onChange={event => {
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
        </label>
        <InsightReadState state={detail} loading={t('optimization.skillGenerator.loadingSessionContent')} />
      </>}
      {session && <>
        <form key={session.id + ':' + session.title} onSubmit={rename} className="mb-3 flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-sm">{t('optimization.skillGenerator.sessionName')}<Input name="title" defaultValue={session.title} maxLength={120} disabled={busy} required /></label>
          <Button variant="outline" size="sm" type="submit" disabled={busy}>{t('optimization.skillGenerator.saveName')}</Button>
          <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>{t('optimization.skillGenerator.deleteSession')}</Button>
        </form>
        {confirmDelete && <section className="mb-3 space-y-2 rounded-md border border-border p-3 text-sm" aria-label={t('optimization.skillGenerator.confirmGenerationSessionDeletion')}>
          <p>{t('optimization.skillGenerator.deleteThisSessionAndItsMessagesAndFiles')}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={remove}>{t('optimization.skillGenerator.confirmDeletion')}</Button>
          </div>
        </section>}
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="min-w-0 space-y-2">
            <h2 className="font-semibold">{t('optimization.skillGenerator.conversation')}</h2>
            {session.messages.length ? (
              <ol className="space-y-2">
                {session.messages.map(item => <li className="rounded-md border border-border p-3 text-sm" key={item.id}>
                  <p className="mb-1 font-medium">{item.role === 'user' ? t('optimization.skillGenerator.you') : t('optimization.skillGenerator.skillGenerationAssistant')}</p>
                  <p className="whitespace-pre-wrap break-words">{item.content}</p>
                </li>)}
              </ol>
            ) : <p className="text-sm text-foreground-muted">{t('optimization.skillGenerator.sendAMessageToStartGenerating')}</p>}
            {streamText && <div className="whitespace-pre-wrap break-words rounded-md border border-border p-3 text-sm">{streamText}</div>}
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
              <label className="grid gap-1 text-sm">{t('optimization.skillGenerator.message')}<textarea className="min-h-20 rounded-md border border-border bg-background p-2" maxLength={32_768} required
                  onChange={event => setMessage(event.target.value)} disabled={busy} value={message} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={busy || !message.trim()}>{streaming ? t('optimization.skillGenerator.generating') : t('optimization.skillGenerator.send')}</Button>
                {streaming && <Button type="button" size="sm" variant="outline" disabled={stopping}
                  onClick={() => void stop()}>{stopping ? t('optimization.skillGenerator.stopping') : t('optimization.skillGenerator.stopGeneration')}</Button>}
              </div>
            </form>
          </section>
          <section className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">{t('optimization.skillGenerator.generatedFiles')}</h2>
              {session.files.some(file => file.path.split('/').at(-1) === 'SKILL.md') &&
                <Button size="sm" disabled={busy} onClick={() => void act(async signal => {
                  const published = await library.publishGenerated(projectId, session.id, signal);
                  if (!signal.aborted) setPublication({ sessionId: session.id, ...published });
                })}>{t('optimization.skillGenerator.publishToSkillLibrary')}</Button>}
            </div>
            {publication?.sessionId === session.id && <p role="status" className="text-sm">{t('optimization.skillCandidateRecords.published') + ' '}<Link className="font-medium text-primary hover:underline"
                href={`/skill-detail?${new URLSearchParams({ name: publication.name, version: String(publication.version) })}`}>
                {publication.name} · v{publication.version}
              </Link>
            </p>}
            <SkillGeneratorFiles key={session.id} projectId={projectId} threadId={session.id}
              title={session.title} revision={refresh} busy={busy} act={act} onDirtyChange={setFilesDirty} />
          </section>
        </div>
      </>}
    </>
  );
}

'use client';

import { useI18n } from '@/i18n/provider';
import { downloadBlob } from '@/lib/client/download-blob';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Clock3, Download, FileText, FolderOpen, FolderSearch, History, MessageSquareText, Plus, Sparkles } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { cn } from '@/lib/utils';
import { CopilotLayout } from './CopilotLayout';
import { WorkbenchAssetPicker } from './WorkbenchAssetPicker';
import { SkillDirectoryUpload } from '@/components/skills/SkillLibraryActions';
import { SkillGenerator } from '@/components/optimization/SkillGenerator';
import { SkillOptimizationSessions } from '@/components/optimization/SkillOptimizationSessions';
import { SkillCandidateRecords } from '@/components/optimization/SkillCandidateRecords';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createSkillWorkbenchClient, type WorkbenchSession, type WorkbenchSessionSummary, type WorkbenchView } from '@/lib/api/skill-workbench';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { WorkbenchStaticQuality } from './WorkbenchStaticQuality';
import { WorkbenchExperiments } from './WorkbenchExperiments';

const api = createSkillWorkbenchClient();
const library = createSkillLibraryClient();
type Result<T> = { value: T } | { error: unknown };
const stageLabels = (t: Translate) => ({ empty: t('skillWorkbench.skillWorkbench.needsPreparation'), preparing: t('skillWorkbench.skillWorkbench.preparing'), ready: t('skillWorkbench.skillWorkbench.ready'), busy: t('skillWorkbench.skillWorkbench.processing') });
const sourceLabels = (t: Translate) => ({ generated: t('skillWorkbench.skillWorkbench.generateDraft'), uploaded: t('skillWorkbench.skillWorkbench.uploadDraft'), management: t('skillWorkbench.skillWorkbench.registeredSkill') });
const typeLabels = (t: Translate) => (new Map([['generation', t('nav.skillWorkspaceGenerate')], ['optimization', t('nav.optimize')], ['evaluation', t('nav.evaluate')], ['experiment', t('nav.experiments')], ['retest', t('optimization.skillCandidateRecords.retest')], ['publish', t('skillWorkbench.skillWorkbench.publish')]]));
const taskLabels = (t: Translate) => (new Map([['pending', t('skillWorkbench.skillWorkbench.waiting')], ['running', t('tracePage.statusRunning')], ['done', t('tracePage.statusSuccess')], ['completed', t('tracePage.statusSuccess')], ['failed', t('tracePage.statusFailed')], ['cancelled', t('platform.modelConfiguration.cancelled')]]));
const views = (t: Translate): [WorkbenchView, string][] => ([['detail', t('skillWorkbench.copilot.detail')], ['evaluation', t('skillWorkbench.copilot.evaluation')], ['experiment', t('skillWorkbench.copilot.experiment')], ['optimization', t('skillWorkbench.copilot.optimization')]]);

function useWorkbenchAction() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFailure(undefined);
    try {
      await operation(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return { run, pending, failure };
}

function ErrorDetails({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="space-y-2 rounded-md border border-border p-3">
      <p className="break-words text-sm text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
    </div>
  );
}

function SessionFiles({ files }: { files: Record<string, string> }) {
  const { t } = useI18n();
  const paths = Object.keys(files).sort((left, right) => left === 'SKILL.md' ? -1 : right === 'SKILL.md' ? 1 : left.localeCompare(right));
  const [requested, select] = useState('SKILL.md');
  const selected = Object.hasOwn(files, requested) ? requested : paths[0];
  const filename = selected?.split('/').at(-1);
  return <section className="flex min-h-80 min-w-0 flex-1 overflow-hidden rounded-md border border-border" aria-label={t('skillWorkbench.skillWorkbench.sessionFiles')}>
    <aside className="w-1/3 max-w-60 shrink-0 overflow-y-auto border-r border-border bg-card p-3">
      <div className="mb-2 flex items-center gap-2 px-2 text-[11px] font-medium text-foreground-muted">
        <FolderOpen className="size-3.5 shrink-0" aria-hidden />{t('optimization.parity.snapshotFiles', { count: paths.length })}
      </div>
      <div className="space-y-0.5">
        {paths.map(path => <button type="button" key={path} onClick={() => select(path)} aria-pressed={path === selected} title={path}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
            path === selected ? 'bg-primary-subtle text-primary' : 'text-foreground-secondary hover:bg-background-secondary')}>
          <FileText className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{path}</span>
        </button>)}
      </div>
    </aside>
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border bg-card px-4">
        <span className="grow truncate text-xs font-medium text-foreground" title={selected}>{selected || t('optimization.parity.noFiles')}</span>
        <button type="button" className="ai-btn-s inline-flex h-7 shrink-0 items-center gap-1.5 text-[11px]" disabled={!selected}
          onClick={() => {
            if (!selected) return;
            downloadBlob(new Blob([files[selected]], { type: 'text/plain;charset=utf-8' }), filename || 'file');
          }}><Download className="size-3.5" aria-hidden />{t('optimization.skillGeneratorFiles.downloadFile')}</button>
      </div>
      <pre className="max-h-[62dvh] min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-background p-5 font-mono text-xs leading-6 text-foreground-secondary">
        {selected ? files[selected] : t('skillWorkbench.skillWorkbench.thisSessionHasNoSavedFiles')}
      </pre>
    </div>
  </section>;
}

function SessionActions({ projectId, session, onChanged, openConversation }: {
  projectId: string;
  session: WorkbenchSession;
  onChanged: (session: WorkbenchSession) => void;
  openConversation: (mode: 'generation' | 'optimization', id: string) => void;
}) {
  const { t } = useI18n();
  const { run, pending, failure } = useWorkbenchAction();
  const [preview, setPreview] = useState<{ name: string; version: number; files: Record<string, string> }>();
  const locked = pending || session.stage === 'busy';
  const draft = session.source === 'uploaded' || session.source === 'generated';
  const { skillName, workVersion } = session;
  const runningOptimization = session.tasks.find(task =>
    task.type === 'optimization' && (task.status === 'running' || task.status === 'pending'));
  return (
    <section className="space-y-3 rounded-md border border-border p-3">
      <h3 className="font-medium">{t('skillWorkbench.skillWorkbench.prepareWorkingVersion')}</h3>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const name = String(data.get('skillName') ?? '').trim();
        const version = Number(data.get('version'));
        if (!name || !Number.isSafeInteger(version) || version < 0) return;
        void run(async signal => {
          const next = await api.bind(projectId, session.id, name, version, signal);
          if (!signal.aborted) onChanged(next);
        });
      }}>
        <label className="grid min-w-0 flex-1 gap-1 text-sm">{t('optimization.skillHistory.skillName')}<Input name="skillName" required defaultValue={session.source === 'management' ? session.skillName ?? '' : ''} disabled={locked} />
        </label>
        <label className="grid w-24 gap-1 text-sm">{t('skillWorkbench.skillWorkbench.versionNumber')}<Input name="version" type="number" min={0} step={1} required disabled={locked}
            defaultValue={session.source === 'management' ? session.workVersion ?? 0 : 0} />
        </label>
        <Button type="button" size="sm" variant="outline" disabled={locked} onClick={event => {
          const form = event.currentTarget.form;
          if (!form?.reportValidity()) return;
          const data = new FormData(form);
          const name = String(data.get('skillName') ?? '').trim();
          const version = Number(data.get('version'));
          if (!name || !Number.isSafeInteger(version) || version < 0) return;
          void run(async signal => {
            const result = await library.getVersion(projectId, name, version, signal, true);
            if (!result.fileContents) throw new Error(t('skillWorkbench.skillWorkbench.couldNotLoadTheFilesForThisVersion'));
            if (!signal.aborted) setPreview({ name, version, files: result.fileContents });
          });
        }}>{t('skillWorkbench.skillWorkbench.previewPublishedVersion')}</Button>
        <Button type="submit" size="sm" variant="outline" disabled={locked}>{t('skillWorkbench.skillWorkbench.linkPublishedVersion')}</Button>
      </form>
      {preview && <div className="space-y-2 rounded-md border border-border p-3">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>{preview.name} · v{preview.version}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => setPreview(undefined)}>{t('skillWorkbench.skillWorkbench.closePreview')}</Button>
        </div>
        <SessionFiles key={JSON.stringify([preview.name, preview.version])} files={preview.files} />
      </div>}
      <SkillDirectoryUpload label={t('skillWorkbench.skillWorkbench.uploadSkillDraft')} disabled={locked} submit={files => void run(async signal => {
        const next = await api.upload(projectId, session.id, files, signal);
        if (!signal.aborted) onChanged(next);
      })} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={locked} onClick={() => void run(async signal => {
          if (session.generatorSessionId) {
            const generator = await api.getGeneration(projectId, session.id, signal);
            if (!signal.aborted) openConversation('generation', generator);
            return;
          }
          const next = await api.beginGeneration(projectId, session.id, signal);
          if (!signal.aborted) {
            onChanged({ ...next.session, generatorSessionId: next.generatorSessionId });
            openConversation('generation', next.generatorSessionId);
          }
        })}>{session.generatorSessionId ? t('skillWorkbench.skillWorkbench.resumeGeneration') : t('skillWorkbench.skillWorkbench.startGeneration')}</Button>
        {session.generatorSessionId && <Button size="sm" variant="outline" disabled={locked} onClick={() => void run(async signal => {
          const next = await api.syncGeneration(projectId, session.id, signal);
          if (!signal.aborted) onChanged(next);
        })}>{t('skillWorkbench.skillWorkbench.syncGeneratedFiles')}</Button>}
        {skillName && workVersion !== null && <>
          <Button size="sm" variant="outline" disabled={locked} onClick={() => void run(async signal => {
            let id = session.optSessionId;
            if (id) id = await api.getOptimization(projectId, session.id, signal);
            else {
              const next = await api.beginOptimization(projectId, session.id, signal);
              id = next.optSessionId;
              if (!signal.aborted) onChanged({ ...next.session, optSessionId: id });
            }
            if (!signal.aborted) {
              openConversation('optimization', id);
            }
          })}>{session.optSessionId ? t('skillWorkbench.skillWorkbench.resumeOptimization') : t('skillWorkbench.skillWorkbench.startOptimization')}</Button>
          {session.optSessionId && <Button size="sm" variant="outline" disabled={locked} onClick={() => void run(async signal => {
            const next = await api.syncOptimization(projectId, session.id, signal);
            if (!signal.aborted) onChanged(next);
          })}>{t('skillWorkbench.skillWorkbench.syncOptimizationCandidate')}</Button>}
        </>}
        {runningOptimization && <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(async signal => {
          await api.cancelOptimization(projectId, session.id, runningOptimization.id, signal);
          const next = await api.getSession(projectId, session.id, signal);
          if (!signal.aborted) onChanged(next);
        })}>{t('skillWorkbench.skillWorkbench.stopCurrentOptimization')}</Button>}
        {draft && session.stage === 'ready' && session.skillName && session.workVersion !== null &&
          <Button size="sm" disabled={locked} onClick={() => {
            const confirmed = session.source !== 'generated';
            if (confirmed && !window.confirm(t('skillWorkbench.skillWorkbench.publishAndActivateThisDraftAsV', { skillName: session.skillName, workVersion: session.workVersion }))) return;
            void run(async signal => {
              const next = await api.publish(projectId, session.id, confirmed, signal);
              if (!signal.aborted) onChanged(next);
            });
          }}>{t('skillWorkbench.skillWorkbench.publishDraft')}</Button>}
      </div>
      {pending && <p role="status" className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.updatingSession')}</p>}
      {failure && <ErrorDetails error={failure.error} />}
    </section>
  );
}

function SessionDetail({ projectId, id, onChanged, copilotHeader }: { projectId: string; id: string; onChanged: () => void; copilotHeader: ReactNode }) {
  const { localeTag, t } = useI18n();
  const [result, setResult] = useState<Result<WorkbenchSession>>();
  const [preview, setPreview] = useState<{ name: string; version: number; files: Record<string, string> }>();
  const [revision, refresh] = useState(0);
  const [conversationView, setConversationView] = useState<{ mode: 'generation' | 'optimization'; id: string }>();
  const viewAction = useWorkbenchAction();
  const reload = useCallback(() => refresh(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    api.getSession(projectId, id, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, id, revision]);

  if (!result || 'error' in result) return <CopilotLayout header={copilotHeader} conversation={<div className="p-4">
    {!result ? <p role="status" className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.loadingWorkbenchSession')}</p> :
      <ErrorDetails error={result.error} />}
  </div>} workspace={<WorkbenchEmpty />} />;
  const session = result.value;
  const { skillName, workVersion, source } = session;
  const registered = source === 'management';
  const asset = skillName && workVersion !== null ? { name: skillName, version: workVersion } : undefined;
  const requested = session.activeView ?? 'detail';
  const active = asset ? requested : 'detail';
  const contextKey = JSON.stringify([session.id, source, skillName, workVersion]);
  const savedRepairTask = session.optSessionId
    ? session.tasks.find(task => task.type === 'optimization' && task.resultId === session.optSessionId) : undefined;

  const conversation = <div className="flex min-w-0 flex-1 flex-col gap-4 px-4 py-3">
    <div className="flex shrink-0 items-center gap-3 rounded-lg border border-border bg-background-secondary px-3 py-2.5">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary-subtle text-primary">◇</span>
      <div className="min-w-0">
        <b className="block truncate text-xs">{session.title || t('optimization.skillOptimizationSessions.untitledSession')}</b>
        <p className="mt-0.5 text-[11px] text-foreground-muted">
          {stageLabels(t)[session.stage]}{source ? ` · ${sourceLabels(t)[source]}` : ''} · {new Date(session.updatedAt).toLocaleString(localeTag)}
        </p>
      </div>
    </div>
    {!asset && <div className="rounded-lg bg-background-secondary px-3 py-3 text-xs leading-5 text-foreground-secondary">
      <b className="text-foreground">{t('skillWorkbench.copilot.greeting')}</b>
      <br />{t('skillWorkbench.copilot.chooseHowToStart')}
    </div>}
    {conversationView && <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={() => setConversationView(undefined)}>{t('optimization.skillGenerator.backToWorkbench')}</Button>
      {conversationView.mode === 'generation' && <Button size="sm" variant="outline" disabled={viewAction.pending}
        onClick={() => void viewAction.run(async signal => {
          const value = await api.syncGeneration(projectId, id, signal);
          if (!signal.aborted) { setResult({ value }); onChanged(); }
        })}>{t('skillWorkbench.skillWorkbench.syncGeneratedFiles')}</Button>}
    </div>}
    {conversationView?.mode === 'generation' && <SkillGenerator key={conversationView.id} embedded projectId={projectId}
      initialSessionId={conversationView.id} workbenchSessionId={id} />}
    {conversationView?.mode === 'optimization' && asset && <SkillOptimizationSessions key={conversationView.id} embedded
      projectId={projectId} name={asset.name} version={asset.version} initialSessionId={conversationView.id} onResolved={reload} />}
    {!conversationView && <SessionActions key={contextKey} projectId={projectId} session={session}
      openConversation={(mode, id) => setConversationView({ mode, id })}
      onChanged={value => { setResult({ value }); onChanged(); }} />}
      <section className="space-y-2">
        <h3 className="font-medium">{t('skillWorkbench.skillWorkbench.messageHistory')}</h3>
        {!session.messages.length ? <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.thisSessionHasNoPastMessages')}</p> :
          <ul className="space-y-2">
            {session.messages.map(message => (
              <li key={message.id} className="space-y-1 rounded-lg bg-background-secondary px-3 py-2 text-xs">
                <p className="font-medium">{message.role === 'user' ? t('nav.userAgent') : message.role === 'assistant' ? t('skillWorkbench.skillWorkbench.assistant') : message.role}</p>
                <p className="whitespace-pre-wrap break-words">{message.content}</p>
              </li>
            ))}
          </ul>}
      </section>

  </div>;
  return <CopilotLayout header={copilotHeader} conversation={conversation} workspace={<>
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-5">
      {asset && <span className="max-w-48 truncate rounded-md border border-border px-2 py-1.5 text-xs">
        {registered ? <Link href={`/skill-detail?${new URLSearchParams({ name: asset.name, version: String(asset.version) })}`}
          className="hover:text-primary">{asset.name} · v{asset.version}</Link> : <>{asset.name} · v{asset.version}</>}
      </span>}
      <nav aria-label={t('skillWorkbench.skillWorkbench.workbenchView')} className="flex flex-wrap items-end gap-1">
        {views(t).map(([item, label]) => <Button key={item} size="sm" variant="ghost"
          className={cn('relative h-10 rounded-none text-xs', item === active && 'text-primary after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-primary')}
          aria-current={item === active ? 'page' : undefined} disabled={(item !== 'detail' && !asset) || viewAction.pending}
          onClick={() => {
            setPreview(undefined);
            if (item === active) return;
            void viewAction.run(async signal => {
              const next = await api.setView(projectId, id, item, signal);
              if (!signal.aborted) {
                setResult(value => value && 'value' in value ? { value: { ...value.value, activeView: next.activeView } } : { value: next });
              }
            });
          }}>{label}</Button>)}
      </nav>

      <WorkbenchAssetPicker projectId={projectId} disabled={viewAction.pending} onChoose={item => void viewAction.run(async signal => {
        const version = await library.getVersion(projectId, item.name, item.version, signal, true);
        if (!version.fileContents) throw new Error(t('skillWorkbench.skillWorkbench.couldNotLoadTheFilesForThisVersion'));
        if (!signal.aborted) setPreview({ ...item, files: version.fileContents });
      })} />
      <Button size="sm" className="ml-auto" variant="ghost" onClick={reload}>{t('skillWorkbench.skillWorkbench.refreshProgress')}</Button>
    </header>
    <div className="flex min-w-0 flex-1 flex-col gap-5 p-5">
      {viewAction.failure && <ErrorDetails error={viewAction.failure.error} />}
      {preview ? <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background-secondary p-3 text-sm">
          <span className="grow">{preview.name} · v{preview.version}</span>
          <Button size="sm" variant="outline" onClick={() => setPreview(undefined)}>{t('skillWorkbench.copilot.returnToSession')}</Button>
          <Button size="sm" variant="outline" disabled={viewAction.pending || session.stage === 'busy'} onClick={() => void viewAction.run(async signal => {
            const value = await api.bind(projectId, id, preview.name, preview.version, signal);
            if (!signal.aborted) { setResult({ value }); setPreview(undefined); onChanged(); }
          })}>{t('skillWorkbench.skillWorkbench.linkPublishedVersion')}</Button>
        </div>
        <SessionFiles key={preview.name + ':' + preview.version} files={preview.files} />
      </section> : <>
        {active === 'detail' && (asset ? <SessionFiles key={JSON.stringify([session.id, session.updatedAt])} files={session.files} /> : <WorkbenchEmpty />)}
        {active === 'evaluation' && asset && <WorkbenchStaticQuality key={contextKey} projectId={projectId} {...asset}
          sessionId={registered ? undefined : session.id} workbenchSessionId={session.id} savedRepairTask={savedRepairTask} onChanged={reload} />}
        {active === 'experiment' && asset && (registered ? <WorkbenchExperiments key={contextKey} projectId={projectId}
          {...asset} sessionId={session.id} onChanged={reload} /> :
          <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.publishTheDraftOrLinkAPublishedVersion')}</p>)}
        {active === 'optimization' && asset && <SkillCandidateRecords key={contextKey}
          projectId={projectId} {...asset} sessionId={registered ? undefined : session.id} revision={Date.parse(session.updatedAt)} />}

      </>}
      {asset && session.tasks.length > 0 && <>
      <section className="space-y-2">
        <h3 className="font-medium">{t('skillWorkbench.skillWorkbench.taskProgress')}</h3>
        {!session.tasks.length ? <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.thisSessionHasNoTasks')}</p> :
          <ul className="divide-y divide-border rounded-md border border-border">
            {session.tasks.map(task => (
              <li key={task.id} className="break-words px-3 py-2 text-sm">
                <span>{typeLabels(t).get(task.type) ?? task.type} · {taskLabels(t).get(task.status) ?? task.status}</span>
                {task.progress?.stage && <span className="ml-2 text-foreground-muted">{task.progress.stage}</span>}
                {task.progress?.percent !== undefined && <span className="ml-2">{task.progress.percent}%</span>}
                {(task.errorCode || task.errorMessage || task.status === 'failed') && <p className="text-error">
                  {task.errorMessage ? `${task.errorMessage} · ` : ''}{task.errorCode ?? 'WORKBENCH_TASK_FAILED'}
                  {task.errorId ? t('skillWorkbench.skillWorkbench.errorId', { errorId: task.errorId }) : ''}
                </p>}
              </li>
            ))}
          </ul>}
      </section>

      </>}
    </div>
  </>} />;
}

function WorkbenchEmpty() {
  const { t } = useI18n();
  return <div className="flex min-h-64 flex-1 items-center justify-center p-8">
    <div className="max-w-md text-center">
      <span className="mx-auto flex size-11 items-center justify-center rounded-xl border border-border bg-card text-primary shadow-sm">
        <FolderSearch className="size-5" />
      </span>
      <h2 className="mt-4 text-base font-semibold">{t('skillWorkbench.copilot.addSkill')}</h2>
      <p className="mt-1 text-sm leading-6 text-foreground-muted">{t('skillWorkbench.copilot.addSkillHelp')}</p>
    </div>
  </div>;
}

export function SkillWorkbench({ projectId, requestedId, basePath = '/skill-workbench' }: {
  projectId: string;
  requestedId?: string;
  basePath?: '/skill-workbench' | '/skills';
}) {
  const { t } = useI18n();
  const router = useRouter();
  const { run, pending, failure } = useWorkbenchAction();
  const [result, setResult] = useState<Result<WorkbenchSessionSummary[]>>();
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => {
    if (!historyOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setHistoryOpen(false); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [historyOpen]);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.listSessions(projectId, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, refresh]);

  const sessions = result && 'value' in result ? result.value : undefined;
  const active = requestedId ?? sessions?.[0]?.id;
  const header = <div className="relative z-30 flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-3">
    <div className="mr-auto flex min-w-0 items-center gap-2">
      <MessageSquareText className="size-4 shrink-0 text-primary" />
      <h2 className="truncate text-sm font-semibold">Skill Copilot</h2>
      <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
    </div>
    <Button size="sm" variant={historyOpen ? 'secondary' : 'outline'} type="button" aria-expanded={historyOpen}
      aria-controls="skill-workbench-history-panel" onClick={() => setHistoryOpen(open => !open)}>
      <History className="size-3.5" />{t('skillWorkbench.skillWorkbench.sessionHistory')}
    </Button>
    <Button size="sm" variant="outline" type="button" disabled={pending} onClick={newConversation}>
      <Plus className="size-3.5" />{t('skillWorkbench.copilot.newConversation')}
    </Button>
    {historyOpen && <>
      <button type="button" className="fixed inset-0 z-10 cursor-default bg-foreground/5" aria-label={t('common.close')} onClick={() => setHistoryOpen(false)} />
      <nav id="skill-workbench-history-panel" aria-label={t('skillWorkbench.skillWorkbench.sessionHistory')}
        className="absolute top-full right-3 z-20 mt-3 flex max-h-[55dvh] w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-lg border border-border bg-card shadow-lg">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3 text-xs font-semibold">
          <History className="size-3.5 text-foreground-secondary" />{t('skillWorkbench.skillWorkbench.sessionHistory')}
          {sessions && <span className="ml-auto text-[10px] font-normal text-foreground-muted">{sessions.length}</span>}
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-auto px-2 py-2">
          {!result && <p role="status" className="p-2 text-xs text-foreground-muted">{t('skillWorkbench.skillWorkbench.loadingSessionHistory')}</p>}
          {result && 'error' in result && <ErrorDetails error={result.error} />}
          {sessions?.length === 0 && <p className="p-2 text-xs text-foreground-muted">{t('skillWorkbench.skillWorkbench.thisProjectHasNoPreviousSessions')}</p>}
          {sessions?.map(session => <Link key={session.id} href={`${basePath}?${new URLSearchParams({ sessionId: session.id })}`}
            aria-current={session.id === active ? 'page' : undefined} onClick={() => setHistoryOpen(false)}
            className={cn('flex items-center gap-2 rounded-md px-2 py-2 text-xs', session.id === active
              ? 'bg-primary-subtle text-primary' : 'text-foreground-secondary hover:bg-background-secondary')}>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-background-secondary text-foreground-muted">
              <Clock3 className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{session.title || t('optimization.skillOptimizationSessions.untitledSession')}</span>
              <span className="mt-0.5 block truncate text-[10px] text-foreground-muted">{session.skillName
                ? `${session.skillName}${session.workVersion === null ? '' : ' · v' + session.workVersion}`
                : stageLabels(t)[session.stage]}</span>
            </span>
          </Link>)}
        </div>
      </nav>
    </>}
  </div>;

  function newConversation() {
    setHistoryOpen(false);
    void run(async signal => {
      const session = await api.create(projectId, t('optimization.skillGenerator.newSession'), signal);
      if (signal.aborted) return;
      setRefresh(value => value + 1);
      router.push(basePath + '?' + new URLSearchParams({ sessionId: session.id }));
    });
  }

  return <>
    <WorkspaceTopBar title={t('skillWorkbench.skillWorkbench.skillWorkbench')} actions={
      <Button size="sm" variant="outline" asChild>
        <Link href="/config/skills">{t('nav.skillManagement')}</Link>
      </Button>
    } />
    {active ? <SessionDetail key={JSON.stringify([projectId, active])} projectId={projectId} id={active}
      copilotHeader={<>{header}{failure && <ErrorDetails error={failure.error} />}</>} onChanged={() => setRefresh(value => value + 1)} /> :
      <CopilotLayout header={header} conversation={<>
        {failure && <ErrorDetails error={failure.error} />}
        {result && 'error' in result && <ErrorDetails error={result.error} />}
        <div className="m-auto max-w-[270px] p-4 text-center">
          <Sparkles className="mx-auto mb-3 size-6 text-primary" />
          <h3 className="text-sm font-semibold">{t('skillWorkbench.copilot.createSession')}</h3>
          <p className="mt-1 text-xs leading-5 text-foreground-muted">{t('skillWorkbench.copilot.createSessionHelp')}</p>
          <Button size="sm" className="mt-4" disabled={pending} onClick={newConversation}>
            <Plus className="size-3.5" />{t('skillWorkbench.skillWorkbench.newWorkbenchSession')}
          </Button>
        </div>
      </>} workspace={<WorkbenchEmpty />} />}
  </>;
}

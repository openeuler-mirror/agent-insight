'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { SkillDirectoryUpload } from '@/components/skills/SkillLibraryActions';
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
const views = (t: Translate): [WorkbenchView, string][] => ([['detail', t('nav.details')], ['evaluation', t('skillWorkbench.skillWorkbench.staticEvaluation')], ['experiment', t('nav.experiments')], ['optimization', t('nav.optimize')]]);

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
  const paths = Object.keys(files).sort();
  const [path, setPath] = useState(() => paths.includes('SKILL.md') ? 'SKILL.md' : paths[0]);
  return (
    <section className="space-y-2">
      <h3 className="font-medium">{t('skillWorkbench.skillWorkbench.sessionFiles')}</h3>
      {!paths.length ? <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.thisSessionHasNoSavedFiles')}</p> :
        <>
          <label className="block max-w-lg text-sm">
            <span className="mb-1 block text-foreground-muted">{t('skillWorkbench.skillWorkbench.previewFile')}</span>
            <select className="w-full rounded-md border border-border bg-background p-2 text-sm" value={path}
              onChange={event => setPath(event.target.value)}>
              {paths.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          {path && Object.hasOwn(files, path) && (
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background-secondary p-4 text-sm">
              {files[path] || t('optimization.skillOptimization.thisFileIsEmpty')}
            </pre>
          )}
        </>}
    </section>
  );
}

function SessionActions({ projectId, session, onChanged }: {
  projectId: string;
  session: WorkbenchSession;
  onChanged: (session: WorkbenchSession) => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const { run, pending, failure } = useWorkbenchAction();
  const [preview, setPreview] = useState<{ name: string; version: number; files: Record<string, string> }>();
  const locked = pending || session.stage === 'busy';
  const draft = session.source === 'uploaded' || session.source === 'generated';
  const { skillName, workVersion } = session;
  const runningOptimization = session.tasks.find(task =>
    task.type === 'optimization' && (task.status === 'running' || task.status === 'pending'));
  const generatorLink = (generatorSessionId: string) =>
    '/skill-generator?' + new URLSearchParams({ sessionId: generatorSessionId, workbenchSessionId: session.id });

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
            if (!signal.aborted) router.push(generatorLink(generator));
            return;
          }
          const next = await api.beginGeneration(projectId, session.id, signal);
          if (!signal.aborted) {
            onChanged({ ...next.session, generatorSessionId: next.generatorSessionId });
            router.push(generatorLink(next.generatorSessionId));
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
              const query = new URLSearchParams({ sessionId: id, workbenchSessionId: session.id });
              router.push(`/skill-opt/${encodeURIComponent(skillName)}/${workVersion}?${query}`);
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

function SessionDetail({ projectId, id, onChanged }: { projectId: string; id: string; onChanged: () => void }) {
  const { localeTag, t } = useI18n();
  const [result, setResult] = useState<Result<WorkbenchSession>>();
  const [revision, refresh] = useState(0);
  const [view, setView] = useState<WorkbenchView>();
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

  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.loadingWorkbenchSession')}</p>;
  if ('error' in result) return <ErrorDetails error={result.error} />;
  const session = result.value;
  const { skillName, workVersion, source } = session;
  const registered = source === 'management';
  const asset = skillName && workVersion !== null ? { name: skillName, version: workVersion } : undefined;
  const requested = view ?? session.activeView ?? 'detail';
  const active = asset ? requested : 'detail';
  const contextKey = JSON.stringify([session.id, source, skillName, workVersion]);
  const savedRepairTask = session.optSessionId
    ? session.tasks.find(task => task.type === 'optimization' && task.resultId === session.optSessionId) : undefined;

  return (
    <div className="min-w-0 space-y-5">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="break-words text-lg font-semibold">{session.title || t('optimization.skillOptimizationSessions.untitledSession')}</h2>
          <Button size="sm" variant="outline" onClick={reload}>{t('skillWorkbench.skillWorkbench.refreshProgress')}</Button>
        </div>
        <p className="text-sm text-foreground-muted">
          {stageLabels(t)[session.stage]}{source ? ` · ${sourceLabels(t)[source]}` : ''} · {new Date(session.updatedAt).toLocaleString(localeTag)}
        </p>
        {skillName && <p className="break-words text-sm">
          {registered && asset ?
            <Link href={`/skill-detail?${new URLSearchParams({ name: skillName, version: String(workVersion) })}`}
              className="text-primary hover:underline">{skillName} · v{workVersion}</Link> :
            <>{skillName}{workVersion === null ? '' : ` · v${workVersion}`}</>}
        </p>}
      </section>
      <nav aria-label={t('skillWorkbench.skillWorkbench.workbenchView')} className="flex flex-wrap gap-2 border-b border-border pb-3">
        {views(t).map(([item, label]) => <Button key={item} size="sm" variant={item === active ? 'secondary' : 'ghost'}
          aria-current={item === active ? 'page' : undefined} disabled={(item !== 'detail' && !asset) || viewAction.pending}
          onClick={() => {
            if (item === active) return;
            setView(item);
            void viewAction.run(async signal => {
              const next = await api.setView(projectId, id, item, signal);
              if (!signal.aborted) setResult(value => value && 'value' in value ? { value: { ...value.value, activeView: next.activeView } } : { value: next });
            });
          }}>{label}</Button>)}
      </nav>
      {viewAction.failure && <ErrorDetails error={viewAction.failure.error} />}
      {(active === 'detail' || active === 'optimization') && <SessionActions key={contextKey} projectId={projectId} session={session}
        onChanged={value => { setResult({ value }); onChanged(); }} />}
      {active === 'detail' && <SessionFiles key={JSON.stringify([session.id, session.updatedAt])} files={session.files} />}
      {active === 'evaluation' && asset && <WorkbenchStaticQuality key={contextKey} projectId={projectId} {...asset}
        sessionId={registered ? undefined : session.id} workbenchSessionId={session.id} savedRepairTask={savedRepairTask} onChanged={reload} />}
      {active === 'experiment' && asset && (registered ? <WorkbenchExperiments key={contextKey} projectId={projectId}
        {...asset} sessionId={session.id} onChanged={reload} /> :
        <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.publishTheDraftOrLinkAPublishedVersion')}</p>)}
      {active === 'optimization' && asset && <SkillCandidateRecords key={contextKey}
        projectId={projectId} {...asset} sessionId={registered ? undefined : session.id} revision={Date.parse(session.updatedAt)} />}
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
      <section className="space-y-2">
        <h3 className="font-medium">{t('skillWorkbench.skillWorkbench.messageHistory')}</h3>
        {!session.messages.length ? <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.thisSessionHasNoPastMessages')}</p> :
          <ul className="divide-y divide-border rounded-md border border-border">
            {session.messages.map(message => (
              <li key={message.id} className="space-y-1 px-3 py-2 text-sm">
                <p className="font-medium">{message.role === 'user' ? t('nav.userAgent') : message.role === 'assistant' ? t('skillWorkbench.skillWorkbench.assistant') : message.role}</p>
                <p className="whitespace-pre-wrap break-words">{message.content}</p>
              </li>
            ))}
          </ul>}
      </section>
    </div>
  );
}

export function SkillWorkbench({ projectId, requestedId }: { projectId: string; requestedId?: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const { run, pending, failure } = useWorkbenchAction();
  const [result, setResult] = useState<Result<WorkbenchSessionSummary[]>>();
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
  return <>
    <PageHeader title={t('skillWorkbench.skillWorkbench.skillWorkbench')} actions={<Button size="sm" disabled={pending} onClick={() => void run(async signal => {
      const session = await api.create(projectId, t('optimization.skillGenerator.newSession'), signal);
      if (!signal.aborted) {
        setRefresh(value => value + 1);
        router.push('/skill-workbench?' + new URLSearchParams({ sessionId: session.id }));
      }
    })}>{t('skillWorkbench.skillWorkbench.newWorkbenchSession')}</Button>} />
    {failure && <ErrorDetails error={failure.error} />}
    <div className="grid items-start gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <section className="min-w-0 space-y-3" aria-label={t('skillWorkbench.skillWorkbench.sessionHistory')}>
        <h2 className="font-medium">{t('skillWorkbench.skillWorkbench.sessionHistory')}</h2>
        {!result && <p role="status" className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.loadingSessionHistory')}</p>}
        {result && 'error' in result && <ErrorDetails error={result.error} />}
        {sessions && !sessions.length && <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.thisProjectHasNoPreviousSessions')}</p>}
        {sessions && sessions.length > 0 && (
          <ul className="space-y-2">
            {sessions.map(session => (
              <li key={session.id}>
                <Link href={`/skill-workbench?${new URLSearchParams({ sessionId: session.id })}`}
                  aria-current={session.id === active ? 'page' : undefined}
                  className="block break-words rounded-md border border-border p-3 text-sm hover:bg-background-secondary aria-[current=page]:border-primary aria-[current=page]:bg-primary-subtle">
                  <span className="block font-medium">{session.title || t('optimization.skillOptimizationSessions.untitledSession')}</span>
                  {session.skillName && <span className="mt-1 block text-xs text-foreground-muted">{session.skillName}</span>}
                  <span className="mt-1 block text-xs text-foreground-muted">{stageLabels(t)[session.stage]}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {active && <SessionDetail key={JSON.stringify([projectId, active])} projectId={projectId} id={active}
        onChanged={() => setRefresh(value => value + 1)} />}
    </div>
  </>;
}

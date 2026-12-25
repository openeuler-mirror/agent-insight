'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { History, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createSpecializedEvaluationApi, type GrayscaleCommand, type GrayscaleTask } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { formatMetric, InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';

import { useEvaluationMutation } from './useEvaluationMutation';
import { GrayscaleSetup } from './GrayscaleSetup';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createSpecializedEvaluationApi();
const states = (t: Translate) => ({
  pending: t('evaluation.grayscaleEvaluation.queued'), running: t('evaluation.grayscaleEvaluation.running'), executed: t('evaluation.grayscaleEvaluation.executionComplete'), evaluating: t('evaluation.grayscaleEvaluation.evaluating'), pass: t('evaluation.grayscaleEvaluation.passed'), fail: t('evaluation.grayscaleEvaluation.failed'),
});


export function GrayscaleTaskDetails({ projectId, taskId, refresh, onChanged }: { projectId: string; taskId: string; refresh: number; onChanged: () => void }) {
  const { t, localeTag } = useI18n();
  const [poll, setPoll] = useState(0);
  const [confirmed, setConfirmed] = useState<{ projectId: string; data: Awaited<ReturnType<typeof api.grayscaleTask>> }>();
  const read = useCallback(async (signal: AbortSignal) => {
    const data = await api.grayscaleTask(projectId, taskId, signal);
    if (!signal.aborted) setConfirmed({ projectId, data });
    return data;
  }, [projectId, taskId, refresh, poll]);
  const result = useInsightRead(read);
  const denied = result?.error instanceof ApiRequestError && [401, 403, 404].includes(result.error.status);
  const previous = confirmed?.projectId === projectId && confirmed.data.id === taskId ? confirmed.data : undefined;
  const task = result?.data ?? (denied ? undefined : previous);
  const mutation = useEvaluationMutation();
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    if (denied) setConfirmed(undefined);
  }, [denied]);
  useEffect(() => {
    if (!result || !task?.activeRun) return;
    const timer = window.setTimeout(() => setPoll(value => value + 1), 2500);
    return () => clearTimeout(timer);
  }, [result, task?.activeRun]);
  function submit(command: GrayscaleCommand) {
    void mutation.run(JSON.stringify(command), async (signal, key) => {
      await api.submitGrayscaleTask(projectId, taskId, command, key, signal);
      if (!signal.aborted) onChanged();
    });
  }
  const entries = Object.entries(task?.caseStatesJson ?? {});
  return (
    <div className="space-y-3">
      <InsightReadState state={result ?? (task && { data: task })} loading={t('evaluation.grayscaleEvaluation.loadingABTasks')} />
      {task && (
        <>
          <section className="space-y-1 rounded-md border border-border p-4 text-sm">
            <h2 className="font-semibold">{task.taskName}</h2>
            <p>{task.skillName} · v{task.skillVersion} · {new Date(task.createdAt).toLocaleString(localeTag)}</p>
            {task.configJson.taskDescription && <p>{task.configJson.taskDescription}</p>}
            {task.configJson.sourceMode && <p>{t('evaluation.grayscaleEvaluation.source', { value1: task.configJson.sourceMode === 'dataset' ? t('evaluation.grayscaleEvaluation.datasets') : t('evaluation.grayscaleEvaluation.existingTraces') })}</p>}
            {task.activeRun && <p role="status">{states(t)[task.activeRun.status]} · {task.activeRun.runId}</p>}
          </section>
          {task.error && <p role="alert" className="break-words text-sm text-error">{errorMessage(new ApiRequestError(500, task.error))}</p>}
          {mutation.error && <p role="alert" className="break-words text-sm text-error">{mutation.error}</p>}
          <form className="flex flex-wrap items-end gap-2 text-sm" key={task.taskName + (task.configJson.taskDescription ?? '')} onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const taskName = String(form.get('name') ?? '').trim();
            if (!taskName) return;
            void mutation.run('update', async signal => {
              await api.updateGrayscaleTask(projectId, taskId, { taskName, taskDescription: String(form.get('description') ?? '').trim() }, signal);
              if (!signal.aborted) onChanged();
            });
          }}>
            <label>{t('evaluation.grayscaleEvaluation.taskName')}<Input name="name" maxLength={120} defaultValue={task.taskName} required /></label>
            <label>{t('evaluation.grayscaleEvaluation.description')}<Input name="description" maxLength={1000} defaultValue={task.configJson.taskDescription} /></label>
            <Button type="submit" size="sm" disabled={mutation.busy}>{t('evaluation.grayscaleEvaluation.saveTaskDetails')}</Button>
          </form>
          <fieldset className="space-y-2 rounded-md border border-border p-4 text-sm" disabled={mutation.busy || Boolean(task.activeRun)}>
            <legend className="font-medium">{t('evaluation.grayscaleEvaluation.selectCasesToCompare')}</legend>
            <ul className="max-h-44 space-y-1 overflow-auto">
            {(task.configJson.inputs ?? entries.map(([id]) => ({ id, label: id }))).map(item => <li key={item.id}>
              <label className="flex gap-2"><input type="checkbox" checked={selected.includes(item.id)} disabled={selected.length >= 100 && !selected.includes(item.id)}
                onChange={event => setSelected(value => event.target.checked ? [...value, item.id] : value.filter(id => id !== item.id))} />{item.label}</label>
            </li>)}
            </ul>
            <div className="flex flex-wrap gap-2">
              {task.configJson.sourceMode !== 'trace' && <Button size="sm" type="button" disabled={!selected.length}
                onClick={() => submit({ action: 'start', caseIds: selected })}>{t('evaluation.grayscaleEvaluation.runSelectedCases')}</Button>}
              <Button size="sm" type="button" variant="outline" disabled={!selected.length}
                onClick={() => submit({ action: 'evaluate', caseIds: selected })}>{t('evaluation.grayscaleEvaluation.scoreSelectedCases')}</Button>
            </div>
          </fieldset>
          {task.activeRun && <Button type="button" size="sm" variant="outline" disabled={mutation.busy} onClick={() => {
            if (window.confirm(t('evaluation.grayscaleEvaluation.stopTheCurrentRunForThis'))) submit({ action: 'abort' });
          }}>{t('evaluation.grayscaleEvaluation.stopRun')}</Button>}
          {entries.length ? (
            <section className="space-y-3">
              <h2 className="font-semibold">{t('evaluation.grayscaleEvaluation.aBCaseComparison')}</h2>
              {entries.map(([id, pair]) => (
                <article key={id} className="rounded-md border border-border p-4 text-sm">
                  <h3 className="break-all font-medium">{t('evaluation.grayscaleEvaluation.case', { id: id })}</h3>
                  <div className="mt-2 grid gap-3 md:grid-cols-2">
                    {(['a', 'b'] as const).map(side => {
                      const value = pair[side];
                      return (
                        <div key={side} className="min-w-0 rounded-md bg-background-secondary p-3">
                          <p className="font-medium">{side === 'a' ? t('evaluation.grayscaleEvaluation.aControl') : t('evaluation.grayscaleEvaluation.bTreatment')}</p>
                          <p className="mt-1 text-foreground-muted">
                            {value ? states(t)[value.status] : t('evaluation.grayscaleEvaluation.noResultsYet')}
                            {value?.score !== undefined && t('evaluation.grayscaleEvaluation.score') + formatMetric(value.score, undefined, localeTag)}
                          </p>
                          {value?.error && <p role="alert" className="mt-1 break-words text-error">{errorMessage(new ApiRequestError(500, value.error))}</p>}
                          {value?.output && <details className="mt-1">
                            <summary className="cursor-pointer text-primary">{t('evaluation.grayscaleEvaluation.viewOutput')}</summary>
                            <pre className="mt-1 max-h-52 overflow-auto whitespace-pre-wrap break-all">{value.output}</pre>
                          </details>}
                          {value?.status === 'fail' && value.runIndex !== undefined && <div className="mt-2 flex flex-wrap gap-2">
                            <Button type="button" size="sm" variant="outline" disabled={mutation.busy || Boolean(task.activeRun)}
                              onClick={() => submit({ action: 'retry-run', caseId: id, side, runIndex: value.runIndex! })}>{t('evaluation.grayscaleEvaluation.retryFailedStage')}</Button>
                            {task.configJson.sourceMode !== 'trace' && <Button type="button" size="sm" variant="outline" disabled={mutation.busy || Boolean(task.activeRun)}
                              onClick={() => submit({ action: 'retry-execution', caseId: id, side, runIndex: value.runIndex! })}>{t('evaluation.grayscaleEvaluation.rerun')}</Button>}
                          </div>}
                          {value?.traceIds?.map(traceId =>
                            <Link key={traceId} className="mt-1 block break-all text-primary hover:underline"
                              href={'/trace/' + encodeURIComponent(traceId)}>Trace {traceId}</Link>,
                          )}
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </section>
          ) : <p className="text-sm text-foreground-muted">{t('evaluation.grayscaleEvaluation.thisTaskHasNoCaseResults')}</p>}
        </>
      )}
    </div>
  );
}

export function GrayscaleEvaluation({ projectId, skill, version }: { projectId: string; skill?: string; version?: number }) {
  const { t, localeTag } = useI18n();
  const urlTaskId = useSearchParams().get('task') || undefined;
  const [taskIntent, setTaskIntent] = useState<{ from?: string; to?: string }>();
  const taskId = taskIntent && taskIntent.from === urlTaskId ? taskIntent.to : urlTaskId;
  const [draftReturn, setDraftReturn] = useState<string | null>();
  const creating = draftReturn !== undefined;
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(value => value + 1), []);
  const [confirmed, setConfirmed] = useState<{ projectId: string; items: GrayscaleTask[] }>();
  const read = useCallback(async (signal: AbortSignal) => {
    const data = await api.grayscaleTasks(projectId, signal);
    if (!signal.aborted) setConfirmed({ projectId, items: data.items });
    return data;
  }, [projectId, refresh]);
  const result = useInsightRead(read);
  const denied = result?.error instanceof ApiRequestError && [401, 403].includes(result.error.status);
  const items = result?.data?.items ?? (!denied && confirmed?.projectId === projectId ? confirmed.items : []);
  const history = items.filter(item => (!skill || item.skillName === skill) && (version === undefined || item.skillVersion === version));
  const selected = taskId ? history.find(item => item.id === taskId) : history[0];
  const drawer = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const setTaskInUrl = useCallback((id?: string | null) => {
    const to = id ?? undefined;
    const url = new URL(window.location.href);
    setTaskIntent(to === urlTaskId ? undefined : { from: urlTaskId, to });
    if (to) url.searchParams.set('task', to);
    else url.searchParams.delete('task');
    window.history.replaceState(null, '', url);
  }, [urlTaskId]);

  useEffect(() => {
    if (denied) setConfirmed(undefined);
  }, [denied]);
  useEffect(() => {
    if (taskIntent && taskIntent.from !== urlTaskId) setTaskIntent(undefined);
  }, [taskIntent, urlTaskId]);
  useEffect(() => {
    const clearTaskIntent = () => setTaskIntent(undefined);
    window.addEventListener('popstate', clearTaskIntent);
    return () => window.removeEventListener('popstate', clearTaskIntent);
  }, []);
  useEffect(() => {
    if (creating && taskId && new URLSearchParams(window.location.search).has('task')) setDraftReturn(undefined);
  }, [creating, taskId]);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!creating && !taskId && selected && url.pathname === '/skill-eval/grayscale' && !url.searchParams.has('task')) {
      setTaskInUrl(selected.id);
    }
  }, [creating, selected, setTaskInUrl, taskId]);
  function startDraft() {
    if (!creating) {
      setDraftReturn(selected?.id ?? null);
      setTaskInUrl();
    }
    drawer.current?.close();
  }
  function openTask(id: string) {
    setDraftReturn(undefined);
    setTaskInUrl(id);
    drawer.current?.close();
  }

  return (
    <>
      <Link href={skill ? '/skill-eval?' + new URLSearchParams({ skill, ...(version !== undefined && { version: String(version) }) }) : '/skill-workbench'} className="mb-3 self-start text-sm text-primary hover:underline">{t(skill ? 'evaluation.grayscaleEvaluation.backToSkillEvaluation' : 'optimization.skillGenerator.backToWorkbench')}</Link>
      <PageHeader title={t('evaluation.grayscaleEvaluation.aBEvaluation')} actions={<>
        <Button size="sm" type="button" onClick={() => {
          if (creating) {
            setTaskInUrl(draftReturn);
            setDraftReturn(undefined);
          } else startDraft();
        }}>{!creating && <Plus size={14} />}{t(creating ? 'evaluation.grayscaleEvaluation.closeForm' : 'evaluation.grayscaleEvaluation.newTask')}</Button>
        <Button variant="outline" size="sm" type="button" onClick={() => drawer.current?.showModal()}>
          <History size={14} />{t('evaluation.grayscaleEvaluation.taskHistory')}
        </Button>
        <Button variant="outline" size="sm" type="button" onClick={reload}>{t('evaluation.grayscaleEvaluation.refresh')}</Button>
      </>} />
      {creating ? <GrayscaleSetup projectId={projectId} initialSkill={skill ?? history.find(item => item.id === draftReturn)?.skillName}
        initialVersion={version} onCreated={id => { openTask(id); reload(); }} /> : <>
        {(!selected || result?.error) && <InsightReadState state={result} loading={t('evaluation.grayscaleEvaluation.loadingABTasks')} />}
        {result?.data && !selected && <p className="text-sm text-foreground-muted" role="status">
          {t(taskId ? 'evaluation.grayscaleEvaluation.taskOutsideHistory' : 'evaluation.grayscaleEvaluation.noABEvaluationTasksYet')}
        </p>}
        {selected && <GrayscaleTaskDetails key={selected.id} projectId={projectId} taskId={selected.id} refresh={refresh} onChanged={reload} />}
      </>}
      <dialog ref={drawer} aria-labelledby={titleId} onClick={event => {
        if (event.target === event.currentTarget) drawer.current?.close();
      }} className="inset-y-0 ml-auto mr-0 h-dvh max-h-none w-full max-w-sm overflow-hidden border-l border-border bg-card p-0 text-foreground shadow-xl backdrop:bg-foreground/25">
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
            <History size={16} aria-hidden="true" />
            <h2 id={titleId} className="text-base font-semibold">{t('evaluation.grayscaleEvaluation.taskHistory')}</h2>
            <span className="text-xs text-foreground-muted">{t('evaluation.grayscaleEvaluation.taskHistoryCount', { count: history.length })}</span>
            <Button type="button" variant="ghost" size="icon" autoFocus className="ml-auto size-7" aria-label={t('common.close')}
              onClick={() => drawer.current?.close()}><X size={16} /></Button>
          </header>
          <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain p-4">
            <Button type="button" variant="outline" className="w-full justify-start border-dashed border-primary-border bg-primary-subtle text-primary"
              onClick={startDraft}><Plus size={14} />{t('evaluation.grayscaleSetup.newABTask')}</Button>
            <div className="flex justify-end">
              <Button type="button" variant="ghost" size="sm" onClick={reload}>{t('evaluation.grayscaleEvaluation.refresh')}</Button>
            </div>
            <InsightReadState state={result} loading={t('evaluation.grayscaleEvaluation.loadingABTasks')} />
            {result?.data && !history.length && <p className="py-5 text-center text-sm text-foreground-muted">
              {t('evaluation.grayscaleEvaluation.noABEvaluationTasksYet')}
            </p>}
            <ul className="space-y-2">
              {history.map(item => {
                const active = !creating && selected?.id === item.id;
                return <li key={item.id}>
                  <button type="button" aria-current={active || undefined} onClick={() => openTask(item.id)}
                    className={`w-full space-y-1 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring ${active ? 'border-primary-border bg-primary-subtle' : 'border-border hover:bg-background-secondary'}`}>
                    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="min-w-0 break-words font-medium">{item.taskName}</span>
                      <time dateTime={item.createdAt} className="text-xs text-foreground-muted">
                        {new Date(item.createdAt).toLocaleString(localeTag, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </time>
                    </span>
                    <span className="block break-words text-xs text-foreground-muted">{item.skillName} · v{item.skillVersion}</span>
                    {item.configJson.taskDescription && <span className="block break-words text-xs text-foreground-muted">{item.configJson.taskDescription}</span>}
                  </button>
                </li>;
              })}
            </ul>
          </div>
        </div>
      </dialog>
    </>
  );
}

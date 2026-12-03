'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { createSpecializedEvaluationApi, type GrayscaleCommand } from '@/lib/api/specialized-evaluation';
import { formatMetric, InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';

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
  const read = useCallback((signal: AbortSignal) => api.grayscaleTask(projectId, taskId, signal), [projectId, taskId, refresh]);
  const result = useInsightRead(read);
  const task = result?.data;
  const mutation = useEvaluationMutation();
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    if (!task?.activeRun) return;
    const timer = window.setTimeout(onChanged, 2500);
    return () => clearTimeout(timer);
  }, [task, onChanged]);
  function submit(command: GrayscaleCommand) {
    void mutation.run(JSON.stringify(command), async (signal, key) => {
      await api.submitGrayscaleTask(projectId, taskId, command, key, signal);
      if (!signal.aborted) onChanged();
    });
  }
  const entries = Object.entries(task?.caseStatesJson ?? {});
  return (
    <div className="space-y-3">
      <InsightReadState state={result} loading={t('evaluation.grayscaleEvaluation.loadingABTasks')} />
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
  const { t } = useI18n();
  const [id, setId] = useState('');
  const [create, setCreate] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(value => value + 1), []);
  const read = useCallback((signal: AbortSignal) => api.grayscaleTasks(projectId, signal), [projectId, refresh]);
  const result = useInsightRead(read);
  const items = result?.data?.items.filter(item => (!skill || item.skillName === skill) && (version === undefined || item.skillVersion === version)) ?? [];
  const selected = items.find(item => item.id === id) ?? items[0];
  return (
    <>
      <Link href={skill ? '/skill-eval?' + new URLSearchParams({ skill, ...(version !== undefined && { version: String(version) }) }) : '/skill-eval'} className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.grayscaleEvaluation.backToSkillEvaluation')}</Link>
      <PageHeader title={t('evaluation.grayscaleEvaluation.aBEvaluation')} actions={<>
        <Button size="sm" type="button" onClick={() => setCreate(value => !value)}>{create ? t('evaluation.grayscaleEvaluation.closeForm') : t('evaluation.grayscaleEvaluation.newTask')}</Button>
        <Button variant="outline" size="sm" onClick={reload}>{t('evaluation.grayscaleEvaluation.refresh')}</Button>
      </>} />
      {create && <GrayscaleSetup projectId={projectId} initialSkill={skill} initialVersion={version} onCreated={value => { setId(value); setCreate(false); reload(); }} />}
      <InsightReadState state={result} loading={t('evaluation.grayscaleEvaluation.loadingABTasks')} />
      {result?.data && !selected && <p className="text-sm text-foreground-muted">{t('evaluation.grayscaleEvaluation.noABEvaluationTasksYet')}</p>}
      {selected && (
        <>
          <label className="mb-4 grid max-w-lg gap-1 text-sm">{t('evaluation.grayscaleEvaluation.evaluationTasks')}
            <select className={insightSelectClass} value={selected.id} onChange={event => setId(event.target.value)}>
              {items.map(item => <option value={item.id} key={item.id}>{item.taskName} · {item.skillName} v{item.skillVersion}</option>)}
            </select>
          </label>
          <GrayscaleTaskDetails key={selected.id} projectId={projectId} taskId={selected.id} refresh={refresh} onChanged={reload} />
        </>
      )}
    </>
  );
}

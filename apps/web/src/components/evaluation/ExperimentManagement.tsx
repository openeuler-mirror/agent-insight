'use client';

import { requestUuid } from '@/lib/client/request-uuid';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createBenchmarkClient, type PreparationReference } from '@/lib/api/benchmark';
import type { Experiment } from '@/lib/api/evaluation';
import {
  createExperimentManagementApi, type CommentScope, type ExperimentComment,
  type ExperimentManagement as ManagementData,
} from '@/lib/api/experiment-management';
import { errorMessage } from '@/lib/errors/api-request';
import { isNativeWorkbenchExperiment } from '@/lib/api/workbench-evaluation';
import { canAppendExperimentCases } from '@/lib/experiment-append-cases';
import { AddExperimentCasesDialog } from './AddExperimentCasesDialog';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createExperimentManagementApi();
const benchmark = createBenchmarkClient();
const textClass = 'w-full rounded-md border border-border bg-background p-2 text-sm';
const panelClass = 'space-y-3 rounded-md border border-border p-4 text-sm';
const caseStateLabel = (t: Translate) => ({ queued: t('evaluation.experimentManagement.queued'), running: t('evaluation.experimentManagement.running'), completed: t('evaluation.experimentManagement.completed'), failed: t('evaluation.experimentManagement.failed'), cancelled: t('evaluation.experimentManagement.canceled') });


async function waitForEnvironment(signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 1500);
    signal.addEventListener('abort', abort, { once: true });
  });
}

const commentBox = {
  width: '100%', minHeight: 56, padding: '7px 9px', fontSize: 12, lineHeight: 1.6,
  borderRadius: 7, border: '1px solid var(--input-border)', background: 'var(--input-bg)',
  color: 'var(--foreground)', resize: 'vertical', boxSizing: 'border-box',
} as const;

export function ExperimentComments({ projectId, id, scope, title, inline = false }: {
  projectId: string;
  id: string;
  scope: CommentScope;
  title: string;
  inline?: boolean;
}) {
  const { t, localeTag } = useI18n();
  const [open, setOpen] = useState(false);
  const visible = inline || open;
  const [comments, setComments] = useState<ExperimentComment[]>();
  const [body, setBody] = useState('');
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const operation = useEvaluationMutation();
  const { caseId, resultId } = scope;
  useEffect(() => {
    if (!visible) return;
    const request = new AbortController();
    const scope: CommentScope = caseId ? { caseId } : resultId ? { resultId } : {};
    setReadError('');
    api.listComments(projectId, id, scope, request.signal).then(response => {
      if (!request.signal.aborted) setComments(response.items);
    }).catch(failure => {
      if (!request.signal.aborted) setReadError(errorMessage(failure));
    });
    return () => request.abort();
  }, [projectId, id, caseId, resultId, visible, refresh]);

  return <section className={inline ? '' : panelClass} aria-label={title}>
    {!inline && <Button variant="outline" size="sm" type="button" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>{title}</Button>}
    {visible && <>
      {inline && <h3 style={{ fontSize: resultId ? 11 : 12, fontWeight: 600, color: 'var(--foreground-muted)', marginBottom: 7 }}>
        {title}{Boolean(comments?.length) && ` · ${comments?.length}`}
      </h3>}
      {readError && <p role="alert" className="mb-2 break-words text-xs text-error">{readError}</p>}
      {!comments && !readError && <p role="status" className="mb-2 text-xs text-foreground-muted">
        {t('evaluation.experimentManagement.loadingComments')}</p>}
      {!inline && comments?.length === 0 && <p className="text-foreground-muted">{t('evaluation.experimentManagement.noCommentsYet')}</p>}
      {!!comments?.length && <div className="mb-2 grid gap-1.5">{comments.map(comment => <div key={comment.id}
        className="rounded-[7px] border border-border bg-background-secondary px-[9px] py-[7px]">
        <div className="mb-[3px] flex items-center gap-[7px] text-[11px]">
          <span className="font-semibold">{comment.author}</span>
          <time dateTime={comment.createdAt} className="text-[10.5px] text-foreground-muted">
            {new Date(comment.createdAt).toLocaleString(localeTag)}
          </time>
          {comment.canDelete && <button className="ml-auto rounded-[5px] border border-border bg-card px-[7px] py-px text-[10.5px] text-foreground-muted"
            type="button" disabled={operation.busy} onClick={() => {
              if (window.confirm(t('evaluation.experimentManagement.deleteThisComment'))) {
                void operation.run('delete:' + comment.id, async signal => {
                  await api.deleteComment(projectId, id, comment.id, signal);
                  if (!signal.aborted) setRefresh(value => value + 1);
                });
              }
            }}>{t('evaluation.experimentManagement.deleteComment')}</button>}
        </div>
        <p className="whitespace-pre-wrap break-words text-xs leading-[1.65]">{comment.body}</p>
      </div>)}</div>}
      <form onSubmit={event => {
        event.preventDefault();
        if (!body.trim()) return;
        void operation.run('comment', async signal => {
          await api.addComment(projectId, id, scope, body.trim(), signal);
          if (!signal.aborted) {
            setBody('');
            setRefresh(value => value + 1);
          }
        });
      }}>
        <textarea aria-label={title} style={commentBox} value={body} onChange={event => setBody(event.target.value)}
          placeholder={inline ? t(resultId ? 'evaluation.caseStyle.resultCommentPlaceholder' :
            caseId ? 'evaluation.caseStyle.caseCommentPlaceholder' : 'evaluation.harborReport.experimentCommentPlaceholder') : undefined}
          maxLength={2000} disabled={operation.busy} required />
        <div className="mt-1.5 flex flex-wrap items-center gap-[9px]">
          <Button size="sm" className="h-auto rounded-md px-3 py-1 text-[11.5px] font-semibold" type="submit"
            disabled={operation.busy || !body.trim()}>
            {t(operation.busy ? 'evaluation.caseStyle.submittingComment' : 'evaluation.experimentManagement.postComment')}
          </Button>
          {operation.error && <p role="alert" className="break-words text-[11px] text-error">{operation.error}</p>}
        </div>
      </form>
    </>}
  </section>;
}

export function ExperimentManagement({ projectId, id, experiment, onChanged, tableIncludesCases = false }: {
  projectId: string;
  id: string;
  experiment?: Experiment;
  tableIncludesCases?: boolean;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const operation = useEvaluationMutation();
  const reuseRequest = useRef<string>(undefined);
  const [open, setOpen] = useState(false);
  const [appendOpen, setAppendOpen] = useState(false);
  const [data, setData] = useState<ManagementData>();
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const path = '/experiments/' + encodeURIComponent(id);

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setReadError('');
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const value = await api.listCases(projectId, id, { cursor }, request.signal);
        if (request.signal.aborted) return;
        setData(value);
        if (value.cases.some(item => item.retry?.state === 'queued' || item.retry?.state === 'running' ||
            item.comparisonSide && (item.state === 'queued' || item.state === 'running'))) {
          timer = setTimeout(() => void read(), 1000);
        }
      } catch (failure) {
        if (!request.signal.aborted) setReadError(errorMessage(failure));
      }
    }
    void read();
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [projectId, id, cursor, refresh, open]);

  function reload() {
    setRefresh(value => value + 1);
    onChanged?.();
  }

  const nativeWorkbench = isNativeWorkbenchExperiment(id);
  const workbenchRuntime = nativeWorkbench && experiment?.plan.mode === 'execute_then_score';
  return <div className="mt-5 space-y-3">
    <section className={panelClass}>
      <div className="flex flex-wrap gap-2">
        {!tableIncludesCases && <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {t('evaluation.experimentManagement.viewAndManageExperimentCases')}
        </Button>}
        {experiment && <>
          <Button type="button" variant="outline" size="sm" disabled={operation.busy} onClick={() => {
            if (window.confirm(t('evaluation.experimentManagement.startANewRunWithThis'))) void operation.run('copy', async (signal, key) => {
              let environment: PreparationReference | undefined;
              const nativeExperiment = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id);
              if (!nativeExperiment && !workbenchRuntime && experiment.plan.mode !== 'score_only') {
                reuseRequest.current ??= requestUuid();
                let task = await benchmark.prepareReuse(projectId, id, reuseRequest.current, signal);
                while (task.state === 'checking' || task.state === 'preparing') {
                  setNotice(task.message);
                  await waitForEnvironment(signal);
                  task = await benchmark.preparation(projectId, task.taskId, signal);
                }
                if (task.state === 'ready') environment = task;
                else if (task.state !== 'skipped') {
                  reuseRequest.current = undefined;
                  throw new Error([task.message, ...task.issues.map(issue => issue.code),
                    'EXPERIMENT_ENVIRONMENT_NOT_READY'].filter(Boolean).join(' · '));
                }
              }
              const created = await api.copyExperiment(projectId, id, key, signal, environment);
              reuseRequest.current = undefined;
              if (!signal.aborted) router.push('/experiments/' + encodeURIComponent(created.id));
            });
          }}>{t('evaluation.experimentManagement.repeatWithSameConfiguration')}</Button>
          {!workbenchRuntime && <>
          {!tableIncludesCases && canAppendExperimentCases(experiment) && <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setAppendOpen(true)}>{t('evaluation.experimentManagement.addTraceCases')}</Button>}
          {experiment.plan.dataset && <Button type="button" variant="outline" size="sm" disabled={operation.busy || experiment.state === 'running' || experiment.state === 'queued'}
            onClick={() => void operation.run('rescan', async (signal, key) => {
              const result = await api.rescanExperiment(projectId, id, key, signal);
              if (signal.aborted) return;
              setNotice(t('evaluation.experimentManagement.rescanAddedCasesAndReused', { added: result.added, reused: result.reused }));
              reload();
            })}>{t('evaluation.experimentManagement.rescanTraces')}</Button>}
          </>}
          <Button type="button" variant="outline" size="sm" disabled={operation.busy}
            onClick={() => {
              if (window.confirm(t('evaluation.experimentManagement.deleteThisExperimentRunningTasksWill'))) void operation.run('delete', async signal => {
                await api.deleteExperiment(projectId, id, signal);
                if (!signal.aborted) router.push('/experiments');
              });
            }}>{t('evaluation.experimentManagement.deleteExperiment')}</Button>
        </>}

      </div>
      {notice && <p role="status">{notice}</p>}
      {operation.error && <p className="text-error" role="alert">{operation.error}</p>}
      {open && <>
        {readError && <p className="text-error" role="alert">{readError}</p>}
        {!data && !readError && <p role="status">{t('evaluation.experimentManagement.loadingCase')}</p>}
        {data && <>
          <form key={data.name} className="flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
            if (name && name !== data.name) void operation.run('rename', async signal => {
              await api.renameExperiment(projectId, id, name, signal);
              if (!signal.aborted) reload();
            });
          }}>
            <label className="block">{t('evaluation.experimentManagement.experimentName')}<Input name="name" maxLength={120} defaultValue={data.name} required /></label>
            <Button size="sm" type="submit" disabled={operation.busy}>{t('evaluation.experimentManagement.saveName')}</Button>
          </form>
          {data.watchMode && <Button type="button" variant="outline" size="sm" disabled={operation.busy}
            onClick={() => void operation.run('stop-watch', async signal => {
              await api.stopWatch(projectId, id, signal);
              if (!signal.aborted) reload();
            })}>{t('evaluation.experimentManagement.stopAutomaticTracking')}</Button>}
          <ul className="space-y-2">
            {data.cases.map(item => <li key={item.id} className="break-words">
              {item.comparisonSide && <span className="font-medium">{t(item.comparisonSide === 'a'
                ? 'evaluation.grayscaleEvaluation.aControl' : 'evaluation.grayscaleEvaluation.bTreatment')} · v{item.comparisonVersion} · </span>}
              <Link className="text-primary hover:underline" href={path + '/cases/' + encodeURIComponent(item.id)}>{item.input || item.id}</Link>
              {' · '}{caseStateLabel(t)[item.state]}
            </li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            {cursor && <Button type="button" variant="outline" size="sm" onClick={() => setCursor(undefined)}>{t('evaluation.experimentManagement.firstPage')}</Button>}
            {data.nextCursor && <Button type="button" variant="outline" size="sm" onClick={() => setCursor(data.nextCursor)}>{t('evaluation.experimentManagement.nextPage')}</Button>}
          </div>
        </>}

      </>}
    </section>
    {appendOpen && experiment && canAppendExperimentCases(experiment) && <AddExperimentCasesDialog projectId={projectId} experiment={experiment} onClose={() => setAppendOpen(false)}
      onAdded={message => { setNotice(message); setAppendOpen(false); reload(); }} />}
    {!nativeWorkbench && <ExperimentComments projectId={projectId} id={id} scope={{}} title={t('evaluation.experimentManagement.experimentComments')} />}
  </div>;
}

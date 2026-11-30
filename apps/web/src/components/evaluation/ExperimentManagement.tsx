'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createBenchmarkClient, type PreparationReference } from '@/lib/api/benchmark';
import { createEvaluationClient, type DatasetVersion, type Experiment, type ExperimentEvidence } from '@/lib/api/evaluation';
import {
  createExperimentManagementApi, type CommentScope, type ExperimentComment, type ExperimentManagedResult,
  type ExperimentManagement as ManagementData,
} from '@/lib/api/experiment-management';
import { ApiRequestError, createObservationClient, errorMessage, type TraceSummary } from '@/lib/api/observation';
import { SpanPicker } from './ExperimentForm';
import { ExperimentCaseDiagnosis } from './ExperimentCaseDiagnosis';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createExperimentManagementApi();
const evaluations = createEvaluationClient();
const benchmark = createBenchmarkClient();
const observations = createObservationClient();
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

function ExperimentComments({ projectId, id, scope, title }: {
  projectId: string;
  id: string;
  scope: CommentScope;
  title: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [comments, setComments] = useState<ExperimentComment[]>();
  const [body, setBody] = useState('');
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const operation = useEvaluationMutation();
  const { caseId, resultId } = scope;
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    const scope: CommentScope = caseId ? { caseId } : resultId ? { resultId } : {};
    setReadError('');
    api.listComments(projectId, id, scope, request.signal).then(response => {
      if (!request.signal.aborted) setComments(response.items);
    }).catch(failure => {
      if (!request.signal.aborted) setReadError(errorMessage(failure));
    });
    return () => request.abort();
  }, [projectId, id, caseId, resultId, open, refresh]);

  return <section className={panelClass}>
    <Button variant="outline" size="sm" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{title}</Button>
    {open && <>
      {(readError || operation.error) && <p role="alert" className="text-error">{readError || operation.error}</p>}
      {!comments && !readError && <p role="status">{t('evaluation.experimentManagement.loadingComments')}</p>}
      {comments?.length === 0 && <p className="text-foreground-muted">{t('evaluation.experimentManagement.noCommentsYet')}</p>}
      {comments?.map(comment => <div key={comment.id} className="border-b border-border pb-2">
        <p className="text-xs text-foreground-muted">{comment.author} · {comment.createdAt}</p>
        <p className="whitespace-pre-wrap break-words">{comment.body}</p>
        {comment.canDelete && <Button variant="outline" size="sm" type="button" disabled={operation.busy}
          onClick={() => {
            if (window.confirm(t('evaluation.experimentManagement.deleteThisComment'))) void operation.run('delete:' + comment.id, async signal => {
              await api.deleteComment(projectId, id, comment.id, signal);
              if (!signal.aborted) setRefresh(value => value + 1);
            });
          }}>{t('evaluation.experimentManagement.deleteComment')}</Button>}
      </div>)}
      <form className="space-y-2" onSubmit={event => {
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
        <label className="block">{t('evaluation.experimentManagement.comment')}<textarea className={textClass} value={body} onChange={event => setBody(event.target.value)} maxLength={2000} disabled={operation.busy} required /></label>
        <Button size="sm" type="submit" disabled={operation.busy || !body.trim()}>{t('evaluation.experimentManagement.postComment')}</Button>
      </form>
    </>}
  </section>;
}

function ManagedScore({ projectId, id, result, onChanged }: {
  projectId: string;
  id: string;
  result: ExperimentManagedResult;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const operation = useEvaluationMutation();
  const [score, setScore] = useState(String(result.humanScore ?? (result.status === 'scored' ? result.score : '')));
  const [reason, setReason] = useState(result.humanReason ?? '');
  const [editing, setEditing] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const numeric = Number(score);
  const canSave = score.trim() !== '' && Number.isFinite(numeric) && numeric >= 0 && numeric <= 100 && Boolean(reason.trim());

  function save(clear: boolean) {
    if (!clear && !canSave) return;
    void operation.run('score', async signal => {
      const value = await api.updateScore(projectId, id, result.id,
        clear ? { humanScore: null } : { humanScore: numeric, humanReason: reason.trim() }, signal);
      if (signal.aborted) return;
      setScore(String(value.humanScore ?? (value.status === 'scored' ? value.score : '')));
      setReason(value.humanReason ?? '');
      setEditing(false);
      onChanged();
    });
  }

  return <div className={panelClass}>
    <p className="font-medium">{result.evaluator.key} · {result.evaluator.version}</p>
    <p>{result.status === 'scored' ? t('evaluation.experimentManagement.automatedScore', { score: result.score }) : t('evaluation.experimentManagement.unscored', { reason: result.reason })}</p>
    {result.humanScore !== null && <p className="whitespace-pre-wrap break-words">{t('evaluation.experimentManagement.manualScore', { humanScore: result.humanScore, humanReason: result.humanReason, humanBy: result.humanBy, humanAt: result.humanAt })}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" type="button" disabled={operation.busy} onClick={() => void operation.run('retry', async (signal, key) => {
        await api.retryResult(projectId, id, result.id, key, signal);
        if (!signal.aborted) {
          setAccepted(true);
          onChanged();
        }
      })}>{t('evaluation.experimentManagement.reEvaluateThisResult')}</Button>
      {result.status === 'scored' && <Button size="sm" variant="outline" type="button" disabled={operation.busy}
        onClick={() => setEditing(value => !value)}>{t('evaluation.experimentManagement.adjustScore')}</Button>}
      {result.humanScore !== null && <Button size="sm" variant="outline" type="button" disabled={operation.busy}
        onClick={() => {
          if (window.confirm(t('evaluation.experimentManagement.removeThisManualAdjustmentAndRestore'))) save(true);
        }}>{t('evaluation.experimentManagement.removeManualAdjustment')}</Button>}
    </div>
    {accepted && <p role="status">{t('evaluation.experimentManagement.reEvaluationSubmitted')}</p>}
    {operation.error && <p role="alert" className="text-error">{operation.error}</p>}
    {editing && <form className="space-y-2" onSubmit={event => { event.preventDefault(); save(false); }}>
      <label className="block">{t('evaluation.experimentManagement.manualScore2')}<Input type="number" min="0" max="100" step="0.1" value={score} onChange={event => setScore(event.target.value)} required /></label>
      <label className="block">{t('evaluation.experimentManagement.reasonForAdjustment')}<textarea className={textClass} value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} required /></label>
      <Button size="sm" disabled={operation.busy || !canSave} type="submit">{t('evaluation.experimentManagement.saveManualScore')}</Button>
    </form>}
    <ExperimentComments projectId={projectId} id={id} scope={{ resultId: result.id }} title={t('evaluation.experimentManagement.resultComments')} />
  </div>;
}

function AppendCases({ projectId, experiment, onChanged }: {
  projectId: string;
  experiment: Experiment;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [dataset, setDataset] = useState<DatasetVersion>();
  const [traces, setTraces] = useState<TraceSummary[]>();
  const [traceCursor, setTraceCursor] = useState<string>();
  const [readError, setReadError] = useState('');
  const [activeCase, setActiveCase] = useState('');
  const [pick, setPick] = useState<ExperimentEvidence>();
  const [reference, setReference] = useState('');
  const [notice, setNotice] = useState('');
  const operation = useEvaluationMutation();
  const pinned = experiment.plan.dataset;

  useEffect(() => {
    const request = new AbortController();
    Promise.all([
      evaluations.get(projectId, pinned.id, pinned.revision, request.signal),
      observations.list(projectId, request.signal),
    ]).then(([version, page]) => {
      if (request.signal.aborted) return;
      if (version.id !== pinned.id || version.revision !== pinned.revision || version.digest !== pinned.digest) {
        throw new Error(t('evaluation.experimentManagement.theReturnedDatasetDoesNotMatch') + ' · WEB_CASE_DATASET_MISMATCH');
      }
      setDataset(version);
      setTraces(page.items);
      setTraceCursor(page.nextCursor);
    }).catch(failure => {
      if (!request.signal.aborted) setReadError(errorMessage(failure));
    });
    return () => request.abort();
  }, [projectId, pinned.id, pinned.revision, pinned.digest]);

  const item = dataset?.cases.find(entry => entry.id === activeCase);
  return <section className={panelClass}>
    <h3 className="font-medium">{t('evaluation.experimentManagement.addCasesToThisExperiment')}</h3>
    {(readError || operation.error) && <p className="text-error" role="alert">{readError || operation.error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!dataset && !readError && <p role="status">{t('evaluation.experimentManagement.loadingDatasetsAndTraces')}</p>}
    {dataset && traces && <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (!pick) return;
      const entry = { ...pick, ...(reference.trim() ? { referenceOutput: reference } : {}) };
      void operation.run('append:' + JSON.stringify(entry), async (signal, key) => {
        const value = await api.appendCases(projectId, experiment.id, [entry], key, signal);
        if (signal.aborted) return;
        setNotice(t('evaluation.experimentManagement.addedCasesAndReused', { added: value.added, reused: value.reused, value3: value.evaluating ? t('evaluation.experimentManagement.scoringRequested') : '' }));
        setActiveCase('');
        setPick(undefined);
        setReference('');
        onChanged();
      });
    }}>
      <fieldset disabled={operation.busy} className="space-y-2">
        <label className="block">{t('evaluation.experimentManagement.casesInThePinnedDataset')}<select className={textClass} value={activeCase} onChange={event => {
          const next = event.target.value;
          setActiveCase(next);
          setPick(undefined);
          setReference(dataset.cases.find(entry => entry.id === next)?.expectedOutput ?? '');
        }}>
          <option value="">{t('evaluation.experimentManagement.selectCases')}</option>
          {dataset.cases.map(entry => <option key={entry.id} value={entry.id}>{entry.input || entry.id}</option>)}
        </select></label>
        {traceCursor && <Button variant="outline" size="sm" type="button" onClick={() => void operation.run('more-traces', async signal => {
          const page = await observations.list(projectId, signal, traceCursor);
          if (signal.aborted) return;
          setTraces(previous => [...(previous ?? []), ...page.items]);
          setTraceCursor(page.nextCursor);
        })}>{t('evaluation.experimentManagement.loadMoreTraces')}</Button>}
        {item && <ul><SpanPicker key={item.id} projectId={projectId} item={item} traces={traces} onChange={setPick} /></ul>}
        {item && <label className="block">{t('evaluation.experimentManagement.referenceAnswer')}<textarea className={textClass} value={reference} onChange={event => setReference(event.target.value)} /></label>}
        <Button size="sm" type="submit" disabled={!pick}>{t('evaluation.experimentManagement.addCases')}</Button>
      </fieldset>
    </form>}
  </section>;
}

export function ExperimentManagement({ projectId, id, experiment, caseId, onChanged }: {
  projectId: string;
  id: string;
  experiment?: Experiment;
  caseId?: string;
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
        const value = await api.listCases(projectId, id, { caseId, cursor }, request.signal);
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
  }, [projectId, id, caseId, cursor, refresh, open]);

  function reload() {
    setRefresh(value => value + 1);
    onChanged?.();
  }

  const selectedCase = data?.cases.find(item => item.id === caseId);
  const workbenchRuntime = id.startsWith('wb-native-exp-') && experiment?.plan.mode === 'execute_then_score';
  const retryRunning = selectedCase?.retry?.state === 'queued' || selectedCase?.retry?.state === 'running';
  const retryError = selectedCase?.retry?.error;
  return <div className="mt-5 space-y-3">
    <section className={panelClass}>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {caseId ? t('evaluation.experimentManagement.manageThisCaseAndScores') : t('evaluation.experimentManagement.viewAndManageExperimentCases')}
        </Button>
        {experiment && <>
          <Button type="button" variant="outline" size="sm" disabled={operation.busy} onClick={() => {
            if (window.confirm(t('evaluation.experimentManagement.startANewRunWithThis'))) void operation.run('copy', async (signal, key) => {
              let environment: PreparationReference | undefined;
              const nativeExperiment = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id);
              if (!nativeExperiment && !workbenchRuntime && experiment.plan.mode !== 'score_only') {
                reuseRequest.current ??= crypto.randomUUID();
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
          <Button type="button" variant="outline" size="sm" aria-expanded={appendOpen} onClick={() => setAppendOpen(value => !value)}>{t('evaluation.experimentManagement.addTraceCases')}</Button>
          <Button type="button" variant="outline" size="sm" disabled={operation.busy || experiment.state === 'running' || experiment.state === 'queued'}
            onClick={() => void operation.run('rescan', async (signal, key) => {
              const result = await api.rescanExperiment(projectId, id, key, signal);
              if (signal.aborted) return;
              setNotice(t('evaluation.experimentManagement.rescanAddedCasesAndReused', { added: result.added, reused: result.reused }));
              reload();
            })}>{t('evaluation.experimentManagement.rescanTraces')}</Button>
          </>}
          <Button type="button" variant="outline" size="sm" disabled={operation.busy}
            onClick={() => {
              if (window.confirm(t('evaluation.experimentManagement.deleteThisExperimentRunningTasksWill'))) void operation.run('delete', async signal => {
                await api.deleteExperiment(projectId, id, signal);
                if (!signal.aborted) router.push('/experiments');
              });
            }}>{t('evaluation.experimentManagement.deleteExperiment')}</Button>
        </>}
        {caseId && <>
          <Button type="button" variant="outline" size="sm" disabled={operation.busy || retryRunning}
            onClick={() => void operation.run('retry', async (signal, key) => {
              await api.retryCase(projectId, id, caseId, key, signal);
              if (signal.aborted) return;
              setNotice(t('evaluation.experimentManagement.rerunSubmitted'));
              setOpen(true);
              reload();
            })}>{t('evaluation.experimentManagement.rerunCase')}</Button>
          <Button type="button" variant="outline" size="sm" disabled={operation.busy}
            onClick={() => {
              if (window.confirm(t('evaluation.experimentManagement.removeThisCaseFromTheExperiment'))) void operation.run('delete-case', async signal => {
                const result = await api.deleteCase(projectId, id, caseId, signal);
                if (!signal.aborted) router.push(result.experimentDeleted ? '/experiments' : path);
              });
            }}>{t('evaluation.experimentManagement.removeCase')}</Button>
        </>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {operation.error && <p className="text-error" role="alert">{operation.error}</p>}
      {open && <>
        {readError && <p className="text-error" role="alert">{readError}</p>}
        {!data && !readError && <p role="status">{t('evaluation.experimentManagement.loadingCase')}</p>}
        {data && !caseId && <>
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
        {retryError && <p role="alert" className="text-error">{errorMessage(new ApiRequestError(500, retryError))}</p>}
        {selectedCase && <dl className="space-y-2">
          {selectedCase.comparisonSide && <div className="font-medium">{t(selectedCase.comparisonSide === 'a'
            ? 'evaluation.grayscaleEvaluation.aControl' : 'evaluation.grayscaleEvaluation.bTreatment')} · v{selectedCase.comparisonVersion}</div>}
          <div><dt className="font-medium">{t('evaluation.experimentManagement.runStatus')}</dt><dd>{caseStateLabel(t)[selectedCase.state]}</dd></div>
          <div><dt className="font-medium">{t('evaluation.experimentManagement.input')}</dt><dd className="whitespace-pre-wrap break-words">{selectedCase.input}</dd></div>
          {selectedCase.expectedOutput !== undefined && <div><dt className="font-medium">{t('evaluation.experimentManagement.referenceAnswer')}</dt><dd className="whitespace-pre-wrap break-words">{selectedCase.expectedOutput}</dd></div>}
          {selectedCase.actualOutput !== undefined && <div><dt className="font-medium">{t('evaluation.experimentManagement.actualOutput')}</dt><dd className="whitespace-pre-wrap break-words">{selectedCase.actualOutput}</dd></div>}
          {selectedCase.traceId && <div><dt className="font-medium">{t('evaluation.experimentManagement.linkedTrace')}</dt><dd><Link className="text-primary hover:underline"
            href={'/trace/' + encodeURIComponent(selectedCase.traceId)}>{selectedCase.traceId}</Link></dd></div>}
        </dl>}
        {caseId && data?.results.filter(result => result.caseId === caseId).map(result => <ManagedScore key={result.id}
          projectId={projectId} id={id} result={result} onChanged={reload} />)}
      </>}
    </section>
    {appendOpen && experiment && <AppendCases projectId={projectId} experiment={experiment} onChanged={reload} />}
    {caseId && <ExperimentCaseDiagnosis projectId={projectId} id={id} caseId={caseId} />}
    <ExperimentComments projectId={projectId} id={id} scope={caseId ? { caseId } : {}} title={caseId ? t('evaluation.experimentManagement.caseComments') : t('evaluation.experimentManagement.experimentComments')} />
  </div>;
}

'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createEvaluationBatchApi, type BatchConfig, type BatchRunAction, type BatchTaskDetail } from '@/lib/api/modules/evaluation/evaluation-batches';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { localizedServiceError } from '@/lib/shared/errors/api-request';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationBatchApi();
const evaluation = createEvaluationClient();
const observation = createObservationClient();
const statuses = (t: Translate) => ({ pending: t('evaluation.batchEvaluation.notRun'), running: t('evaluation.batchEvaluation.running'), executed: t('evaluation.batchEvaluation.executed'), evaluating: t('evaluation.batchEvaluation.scoring'), pass: t('evaluation.batchEvaluation.completed'), fail: t('evaluation.batchEvaluation.failed') });


function BatchCreator({ projectId, onCreated }: { projectId: string; onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const mutation = useEvaluationMutation();
  const load = useCallback((signal: AbortSignal) => Promise.all([
    evaluation.list(projectId, undefined, signal), evaluation.listEvaluators(projectId, signal), evaluation.listExecutionTargets(projectId, signal),
  ]), [projectId]);
  const assets = useInsightRead(load);
  const [mode, setMode] = useState<BatchConfig['sourceMode']>('dataset');
  const [datasetId, setDatasetId] = useState('');
  const [target, setTarget] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [autoEval, setAutoEval] = useState(true);
  const [extraDatasets, setExtraDatasets] = useState<NonNullable<typeof assets>['data']>();
  const data = extraDatasets ?? assets?.data;
  const dataset = data?.[0].items.find(item => item.id === datasetId);
  const selectedEvaluators = data?.[1].items.filter(item => selected.includes(JSON.stringify([item.key, item.version]))) ?? [];
  const canCreate = Boolean(selectedEvaluators.length && (mode === 'trace' || (dataset && target)));
  return <form className="space-y-3 rounded-md border border-border p-4 text-sm" onSubmit={event => {
    event.preventDefault();
    const taskName = String(new FormData(event.currentTarget).get('taskName') ?? '').trim();
    if (!taskName || !canCreate) return;
    const evaluators = selectedEvaluators.map(({ key, version }) => ({ key, version }));
    const config: BatchConfig = mode === 'dataset' && dataset
      ? { sourceMode: 'dataset', dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, executionTarget: target, autoEval, evaluators }
      : { sourceMode: 'trace', evaluators };
    void mutation.run(JSON.stringify({ taskName, config }), async (signal, key) => {
      const task = await api.create(projectId, taskName, config, key, signal);
      if (!signal.aborted) onCreated(task.id);
    });
  }}>
    <h2 className="font-medium">{t('evaluation.batchEvaluation.createBatchEvaluation')}</h2>
    <InsightReadState state={assets} loading={t('evaluation.batchEvaluation.loadingEvaluationAssets')} />
    {mutation.error && <p className="text-error" role="alert">{mutation.error}</p>}
    {data && <fieldset className="space-y-3" disabled={mutation.busy}>
      <label className="block">{t('evaluation.batchEvaluation.batchName')}<Input name="taskName" maxLength={120} required /></label>
      <label className="block">{t('evaluation.batchEvaluation.caseSource')}
        <ChoiceSelect label={t('evaluation.batchEvaluation.caseSource')} className="ml-2 w-72" value={mode}
          onValueChange={nextValue => setMode(nextValue === 'trace' ? 'trace' : 'dataset')}>
          <option value="dataset">{t('evaluation.batchEvaluation.runDatasetCases')}</option><option value="trace">{t('evaluation.batchEvaluation.scoreExistingTraces')}</option>
        </ChoiceSelect>
      </label>
      {mode === 'dataset' && <>
        <label className="block">{t('evaluation.batchEvaluation.datasetVersion')}
          <ChoiceSelect label={t('evaluation.batchEvaluation.datasetVersion')} className="ml-2 w-72" value={datasetId}
            onValueChange={setDatasetId}>
            <option value="">{t('evaluation.batchEvaluation.selectADataset')}</option>{data[0].items.map(item =>
              <option key={item.id} value={item.id}>{item.name} · {item.revision}</option>)}
          </ChoiceSelect>
        </label>
        {data[0].nextCursor && <Button size="sm" variant="outline" type="button" onClick={() => void mutation.run('more-datasets', async signal => {
          const more = await evaluation.list(projectId, data[0].nextCursor, signal);
          if (!signal.aborted) setExtraDatasets([{ items: [...data[0].items, ...more.items], nextCursor: more.nextCursor }, data[1], data[2]]);
        })}>{t('evaluation.batchEvaluation.loadMoreDatasets')}</Button>}
        <label className="block">{t('evaluation.batchEvaluation.executionTarget')}
          <ChoiceSelect label={t('evaluation.batchEvaluation.executionTarget')} className="ml-2 w-72" value={target}
            onValueChange={setTarget}>
            <option value="">{t('evaluation.batchEvaluation.selectATarget')}</option>{data[2].items.map(item => <option key={item.key} value={item.key}>{item.key} · {item.version}</option>)}
          </ChoiceSelect>
        </label>
        <label className="flex gap-2"><input type="checkbox" checked={autoEval} onChange={event => setAutoEval(event.target.checked)} />{t('evaluation.batchEvaluation.evaluateAutomaticallyAfterExecution')}</label>
      </>}
      <fieldset className="space-y-1"><legend>{t('evaluation.batchEvaluation.evaluators')}</legend>{data[1].items.map(item => {
        const ref = JSON.stringify([item.key, item.version]);
        return <label className="flex gap-2" key={ref}><input type="checkbox" checked={selected.includes(ref)} onChange={event =>
          setSelected(value => event.target.checked ? [...value, ref] : value.filter(id => id !== ref))} />{item.key} · {item.version}</label>;
      })}</fieldset>
      <Button type="submit" size="sm" disabled={!canCreate}>{t('evaluation.batchEvaluation.createBatch')}</Button>
    </fieldset>}
  </form>;
}

function BatchDetails({ projectId, task, onChanged }: { projectId: string; task: BatchTaskDetail; onChanged: () => void }) {
  const { t } = useI18n();
  const mutation = useEvaluationMutation();
  const [selected, setSelected] = useState<string[]>([]);
  const [references, setReferences] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [moreTrace, setMoreTrace] = useState<Awaited<ReturnType<typeof observation.list>>>();
  const config = task.config;
  const read = useCallback(async (signal: AbortSignal) =>
    config.sourceMode === 'trace' ? await observation.list(projectId, signal) : undefined, [projectId, config.sourceMode]);
  const assets = useInsightRead(read);
  const trace = moreTrace ?? assets?.data;

  function submit(command: BatchRunAction) {
    void mutation.run(JSON.stringify(command), async (signal, key) => {
      await api.submit(projectId, task.id, command, key, signal);
      if (!signal.aborted) {
        setNotice(command.action === 'abort' ? t('evaluation.batchEvaluation.stopRequested') : t('evaluation.batchEvaluation.taskAccepted'));
        onChanged();
      }
    });
  }

  return <section className="space-y-4 rounded-md border border-border p-4 text-sm">
    <form className="flex flex-wrap items-end gap-2" key={task.taskName} onSubmit={event => {
      event.preventDefault();
      const name = String(new FormData(event.currentTarget).get('taskName') ?? '').trim();
      if (name && name !== task.taskName) void mutation.run('rename', async signal => {
        await api.rename(projectId, task.id, name, signal);
        if (!signal.aborted) onChanged();
      });
    }}>
      <label className="block">{t('evaluation.batchEvaluation.batchName')}<Input name="taskName" defaultValue={task.taskName} maxLength={120} required /></label>
      <Button type="submit" size="sm" disabled={mutation.busy}>{t('evaluation.batchEvaluation.saveName')}</Button>
    </form>
    {task.activeRun && <p role="status">{t('evaluation.batchEvaluation.run', { id: task.activeRun.id, value2: statuses(t)[task.activeRun.state] })}</p>}
    {notice && <p role="status">{notice}</p>}
    {mutation.error && <p className="text-error" role="alert">{mutation.error}</p>}
    {config.sourceMode === 'trace' && <InsightReadState state={assets} loading={t('evaluation.batchEvaluation.loadingBatchCases')} />}
    <fieldset className="space-y-2" disabled={mutation.busy || Boolean(task.activeRun)}>
      <legend className="font-medium">{config.sourceMode === 'trace' ? t('evaluation.batchEvaluation.selectExistingTraces') : t('evaluation.batchEvaluation.selectCasesFromThePinnedDataset')}</legend>
      <ul className="max-h-56 space-y-1 overflow-auto">
        {(config.sourceMode === 'dataset' ? task.rows.map(row => ({ id: row.id, label: row.input })) :
          trace?.items.map(item => ({ id: item.traceId, label: item.name })) ?? []).map(item => <li key={item.id}>
          <label className="flex gap-2"><input type="checkbox" checked={selected.includes(item.id)}
            disabled={selected.length >= 100 && !selected.includes(item.id)} onChange={event =>
              setSelected(value => event.target.checked ? [...value, item.id] : value.filter(id => id !== item.id))} />{item.label || item.id}</label>
          {config.sourceMode === 'trace' && selected.includes(item.id) && <label className="my-2 grid gap-1 pl-5">
            {t('evaluation.batchEvaluation.referenceForTrace', { trace: item.label || item.id })}
            <textarea className="rounded-md border border-border bg-background p-2" maxLength={4096} value={references[item.id] ?? ''}
              onChange={event => setReferences(previous => ({ ...previous, [item.id]: event.target.value }))} />
          </label>}
        </li>)}
      </ul>
      {trace?.nextCursor && <Button variant="outline" type="button" size="sm" onClick={() => void mutation.run('more-traces', async signal => {
        const page = await observation.list(projectId, signal, trace.nextCursor);
        if (!signal.aborted) setMoreTrace({ ...page, items: [...trace.items, ...page.items] });
      })}>{t('evaluation.batchEvaluation.loadMoreTraces')}</Button>}
      <Button type="button" size="sm" disabled={selected.length === 0} onClick={() => {
        if (config.sourceMode === 'trace') {
          const traces = trace?.items.filter(item => selected.includes(item.traceId)).map(({ traceId, revision }) => {
            const reference = references[traceId];
            return { traceId, revision, ...(reference?.trim() && { reference }) };
          }) ?? [];
          if (traces.length) submit({ action: 'evaluate', traces });
        } else submit({ action: 'start', caseIds: selected });
      }}>{config.sourceMode === 'trace' ? t('evaluation.batchEvaluation.evaluateSelectedTraces') : t('evaluation.batchEvaluation.runSelectedCases')}</Button>
    </fieldset>
    {task.activeRun && <Button type="button" size="sm" variant="outline" disabled={mutation.busy}
      onClick={() => { if (window.confirm(t('evaluation.batchEvaluation.stopTheCurrentRunForThis'))) submit({ action: 'abort' }); }}>{t('evaluation.batchEvaluation.stopRun')}</Button>}
    <h3 className="font-medium">{t('evaluation.batchEvaluation.caseStatus')}</h3>
    {task.rows.length === 0 && <p className="text-foreground-muted">{t('evaluation.batchEvaluation.noRunsYet')}</p>}
    <ul className="space-y-2">{task.rows.map(row => <li key={row.id} className="space-y-2 rounded border border-border p-2">
      <p className="whitespace-pre-wrap break-words">{row.input || row.id}</p>
      <p>{statuses(t)[row.status]}{row.score !== undefined && t('evaluation.batchEvaluation.score', { score: row.score })}</p>
      {row.error && <p className="text-error">{row.error.code === 'EVALUATION_BATCH_REFERENCE_REQUIRED'
        ? t('evaluation.batchEvaluation.referenceRequired') : localizedServiceError(row.error.code, row.error.message)} · {row.error.code} · {row.error.errorId}</p>}
      {row.traceId && <Link className="text-primary hover:underline" href={'/trace/' + encodeURIComponent(row.traceId)}>{t('evaluation.batchEvaluation.viewTrace')}</Link>}
      {(row.status === 'fail' || row.status === 'executed') && <div className="flex flex-wrap gap-2">
        {row.status === 'fail' && config.sourceMode === 'dataset' && <Button type="button" size="sm" variant="outline" disabled={mutation.busy || Boolean(task.activeRun)}
          onClick={() => submit({ action: 'retry-execute', caseIds: [row.id] })}>{t('evaluation.batchEvaluation.retryExecution')}</Button>}
        {(row.canEvaluate || config.sourceMode === 'trace' && row.traceId) &&
          <Button type="button" size="sm" variant="outline" disabled={mutation.busy || Boolean(task.activeRun)}
            onClick={() => submit({ action: 'retry-evaluate', caseIds: [row.id] })}>
            {row.status === 'executed' ? t('evaluation.batchEvaluation.evaluateResult') : t('evaluation.batchEvaluation.retryEvaluation')}
          </Button>}
      </div>}
    </li>)}</ul>
  </section>;
}

export function BatchEvaluation({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState('');
  const [create, setCreate] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const list = useCallback((signal: AbortSignal) => api.list(projectId, signal), [projectId, refresh]);
  const catalog = useInsightRead(list);
  const id = chosen || catalog?.data?.items[0]?.id;
  const details = useCallback((signal: AbortSignal) => api.get(projectId, id!, signal), [projectId, id, refresh]);
  const task = useInsightRead(details, Boolean(id));
  useEffect(() => {
    if (!task?.data?.activeRun) return;
    const timer = window.setTimeout(() => setRefresh(value => value + 1), 2500);
    return () => clearTimeout(timer);
  }, [task?.data]);
  function reload() { setRefresh(value => value + 1); }

  return <div className="space-y-4">
    <Link className="text-sm text-primary hover:underline" href="/experiments">{t('evaluation.experimentNavigation.backToList')}</Link>
    <PageHeader title={t('evaluation.batchEvaluation.batchEvaluation')} actions={<>
      <Button type="button" size="sm" variant="outline" onClick={reload}>{t('evaluation.batchEvaluation.refresh')}</Button>
      <Button type="button" size="sm" onClick={() => setCreate(value => !value)}>{create ? t('evaluation.batchEvaluation.closeForm') : t('evaluation.batchEvaluation.newBatch')}</Button>
    </>} />
    {create && <BatchCreator projectId={projectId} onCreated={value => { setChosen(value); setCreate(false); reload(); }} />}
    <InsightReadState state={catalog} loading={t('evaluation.batchEvaluation.loadingBatches')} />
    {catalog?.data?.items.length === 0 && <p className="text-sm text-foreground-muted">{t('evaluation.batchEvaluation.noBatchEvaluationsYet')}</p>}
    {catalog?.data && id && <label className="block text-sm">{t('evaluation.batchEvaluation.evaluationBatch')}
      <ChoiceSelect label={t('evaluation.batchEvaluation.evaluationBatch')} className="ml-2 w-72" value={id}
        onValueChange={setChosen}>
        {catalog.data.items.map(item => <option key={item.id} value={item.id}>{item.taskName}</option>)}
      </ChoiceSelect>
    </label>}
    {id && <InsightReadState state={task} loading={t('evaluation.batchEvaluation.loadingBatchStatus')} />}
    {task?.data && <BatchDetails key={task.data.id} projectId={projectId} task={task.data} onChanged={reload} />}
  </div>;
}

'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useCallback, useState, type FormEvent } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createCustomEvaluatorApi } from '@/lib/api/modules/evaluation/custom-evaluators';
import { createEvaluationClient, type DatasetSummary } from '@/lib/api/modules/evaluation/evaluation';
import { createFaultHistoryClient } from '@/lib/api/modules/observation/fault-history';
import { caseAnalysisDefaults } from '@/lib/modules/evaluation/trajectory-analysis';
import type { TrajectoryBackend, TrajectoryDatasetRef, TrajectoryDraft, TrajectoryInput, TrajectoryPair, TrajectoryRun } from '@/lib/api/modules/evaluation/trajectory-evaluation';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const datasets = createEvaluationClient();
const evaluators = createCustomEvaluatorApi();
const executions = createFaultHistoryClient();
const trajectoryQuality = 'preset-agent-trace-quality';
const taskCompletion = 'preset-agent-task-completion';
const builtIns = (t: Translate) => [
  { id: trajectoryQuality, name: t('evaluation.trajectoryRunForm.agentTrajectoryQuality') },
  { id: taskCompletion, name: t('evaluation.trajectoryRunForm.agentTaskCompletion') },
];
type Pair = { caseId: string; identifier: string; key: 'taskId' | 'executionId' };
const emptyPair: Pair = { caseId: '', identifier: '', key: 'taskId' };

function reference(dataset: TrajectoryDatasetRef) {
  return { id: dataset.id, revision: dataset.revision, digest: dataset.digest };
}

function parseTaskIds(value: string) {
  return [...new Set(value.split(/\r?\n/).map(item => item.trim()).filter(Boolean))];
}

export function TrajectoryRunForm({
  projectId, backend, skill, version, activeRun, repeatTaskId, busy, submit, configuredEvaluators, referenceDatasets,
}: {
  projectId: string;
  backend: TrajectoryBackend;
  skill?: string;
  version?: number;
  activeRun?: TrajectoryRun;
  repeatTaskId?: string;
  busy: boolean;
  configuredEvaluators?: string[];
  referenceDatasets?: readonly TrajectoryDatasetRef[];
  submit: (draft: TrajectoryDraft, appendRunId?: string) => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<TrajectoryInput['mode']>('traces');
  const scoped = backend === 'experiment' && !!skill;
  const [appendRequested, setAppend] = useState(false);
  const append = scoped ? !!activeRun : appendRequested;
  const [taskIds, setTaskIds] = useState(repeatTaskId ?? '');
  const [datasetId, setDatasetId] = useState('');
  const [selectedDatasets, setSelectedDatasets] = useState<DatasetSummary[]>([]);
  const [formEvaluators, setFormEvaluators] = useState<string[]>(scoped ? [...caseAnalysisDefaults] : [trajectoryQuality]);
  const evaluationIds = configuredEvaluators ?? formEvaluators;
  const [datasetCursor, setDatasetCursor] = useState<string>();
  const [traceCursor, setTraceCursor] = useState<string>();
  const [loadingTraces, setLoadingTraces] = useState(false);
  const [pairs, setPairs] = useState<Pair[]>([{ ...emptyPair, identifier: repeatTaskId ?? '' }]);
  const [error, setError] = useState('');
  const readDatasetPage = useCallback((signal: AbortSignal) => datasets.list(projectId, datasetCursor, signal), [projectId, datasetCursor]);
  const readEvaluators = useCallback((signal: AbortSignal) => evaluators.list(projectId, signal), [projectId]);
  const readExecutions = useCallback((signal: AbortSignal) => executions.list(projectId, traceCursor, signal), [projectId, traceCursor]);
  const datasetPage = useInsightRead(readDatasetPage, mode !== 'empty' && (!scoped || mode === 'pairs'));
  const custom = useInsightRead(readEvaluators, !scoped && !append);
  const tracePage = useInsightRead(readExecutions, loadingTraces);
  const dataset = datasetPage?.data?.items.find(item => item.id === datasetId);
  const readCases = useCallback((signal: AbortSignal) =>
    datasets.get(projectId, datasetId, dataset?.revision, signal), [projectId, datasetId, dataset?.revision]);
  const cases = useInsightRead(readCases, mode === 'pairs' && !!dataset);
  const chosenRun = append ? activeRun : undefined;
  const available = [...builtIns(t), ...custom?.data?.evaluators.filter(item => item.status === 'ready' && item.evaluatorType === 'LLM') ?? []];

  const archivable = tracePage?.data?.items.filter(item => item.taskId || (mode === 'pairs' && backend === 'independent'));

  function chooseDataset(item: DatasetSummary, checked: boolean) {
    setSelectedDatasets(previous => checked ? [...previous, item] : previous.filter(entry => entry.id !== item.id));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (append && !chosenRun) return;
    const form = new FormData(event.currentTarget);
    const taskTitle = chosenRun?.taskTitle ?? String(form.get('title') ?? '').trim();
    const taskDescription = chosenRun?.taskDescription ?? String(form.get('description') ?? '').trim();
    const selectedEvaluators = chosenRun?.evaluatorIds ?? evaluationIds;
    if (!taskTitle || !selectedEvaluators.length) {
      setError(t('evaluation.trajectoryRunForm.enterATaskNameAndSelect') + ' · WEB_TRAJECTORY_EVALUATOR_REQUIRED');
      return;
    }

    let input: TrajectoryInput;
    if (mode === 'empty') {
      const watchedAgent = String(form.get('watchedAgent') ?? '').trim();
      input = { mode, ...(watchedAgent ? { watchedAgent } : {}) };
    } else if (mode === 'traces') {
      const ids = parseTaskIds(taskIds);
      if (!ids.length) {
        setError(t('evaluation.trajectoryRunForm.enterAtLeastOneArchivedExecution') + ' · WEB_TRAJECTORY_TASK_REQUIRED');
        return;
      }
      const references = referenceDatasets ?? selectedDatasets;
      input = { mode, taskIds: ids, ...(references.length ? { referenceDatasets: references.map(reference) } : {}) };
    } else {
      if (!dataset || !cases?.data || cases.data.digest !== dataset.digest || cases.data.revision !== dataset.revision) {
        setError(t('evaluation.trajectoryRunForm.selectAndLoadTheSameDataset') + ' · WEB_TRAJECTORY_DATASET_REQUIRED');
        return;
      }
      if (pairs.some(item => !item.identifier.trim() || !cases.data.cases.some(testCase => testCase.id === item.caseId))) {
        setError(t('evaluation.trajectoryRunForm.selectACaseAndEnterIts') + ' · WEB_TRAJECTORY_PAIR_REQUIRED');
        return;
      }
      const targets: TrajectoryPair[] = pairs.map(({ caseId, key, identifier }) => key === 'taskId'
        ? { caseId, taskId: identifier.trim() } : { caseId, executionId: identifier.trim() });
      if (new Set(targets.map(item => JSON.stringify(item))).size !== targets.length) {
        setError(t('evaluation.trajectoryRunForm.eachCaseAndTaskMayBe') + ' · WEB_TRAJECTORY_DUPLICATE_PAIR');
        return;
      }
      input = { mode, dataset: reference(dataset), pairs: targets };
    }
    submit({ taskTitle, taskDescription: taskDescription || undefined, skillName: skill, skillVersion: version,
      evaluators: selectedEvaluators, input }, chosenRun?.runId);
  }

  return <form className="space-y-4 rounded-md border border-border p-4" onSubmit={handleSubmit}>
    <h2 className="font-semibold">{t('evaluation.trajectoryRunForm.createOrAppendEvaluation')}</h2>
    <fieldset disabled={busy} className="space-y-4">
      {!scoped && !!activeRun && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={append} onChange={event => {
          const selected = event.target.checked;
          setAppend(selected);
          if (selected && mode === 'empty') setMode('traces');
        }} />{t('evaluation.trajectoryRunForm.appendToCurrentBatch', { taskTitle: activeRun.taskTitle })}
      </label>}
      {!chosenRun && <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1 text-sm">{t('evaluation.trajectoryRunForm.taskName')}<Input name="title" required maxLength={120} defaultValue={repeatTaskId ? t('evaluation.trajectoryRunForm.retryTrajectoryEvaluation') : t('evaluation.trajectoryRunForm.trajectoryEvaluation')} /></label>
        <label className="grid gap-1 text-sm">{t('evaluation.trajectoryRunForm.description')}<Input name="description" maxLength={500} /></label>
      </div>}
      <div className="grid gap-2 text-sm">
        <label className="grid max-w-sm gap-1">{t('evaluation.trajectoryRunForm.inputMethod')}
          <ChoiceSelect label={t('evaluation.trajectoryRunForm.inputMethod')} className="w-full" value={mode}
            onValueChange={nextValue => { setMode(nextValue as TrajectoryInput['mode']); setError(''); }}>
            <option value="traces">{t('evaluation.trajectoryRunForm.evaluateCompletedTasks')}</option>
            <option value="pairs">{t('evaluation.trajectoryRunForm.pairTracesWithDatasetCases')}</option>
            {!scoped && !chosenRun && <option value="empty">{t('evaluation.trajectoryRunForm.createBatchOnly')}</option>}
          </ChoiceSelect>
        </label>
        {mode === 'traces' && <label className="grid gap-1">{t('evaluation.trajectoryRunForm.taskIdsOnePerLine')}
          <textarea className="min-h-24 rounded-md border border-border bg-background p-2 font-mono"
            value={taskIds} onChange={event => setTaskIds(event.target.value)} required />
        </label>}
        {mode !== 'empty' && <div className="space-y-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setLoadingTraces(value => !value)}>
            {loadingTraces ? t('evaluation.trajectoryRunForm.hideArchivedTasks') : t('evaluation.trajectoryRunForm.viewArchivedTasks')}
          </Button>
          {loadingTraces && <>
            <InsightReadState state={tracePage} loading={t('evaluation.trajectoryRunForm.loadingExecutionTasks')} />
            <ul className="grid gap-1">
              {archivable?.map(item => <li key={item.executionId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2">
                <div className="min-w-0 break-all"><code>{item.taskId || item.executionId}</code>{item.input && <p className="text-foreground-muted">{item.input}</p>}</div>
                <Button type="button" variant="outline" size="sm" onClick={() => {
                  if (mode === 'traces' && item.taskId) {
                    const id = item.taskId;
                    setTaskIds(value => [...new Set([...parseTaskIds(value), id])].join('\n'));
                  } else if (mode === 'pairs') {
                    const ref = item.taskId ? { key: 'taskId' as const, identifier: item.taskId }
                      : { key: 'executionId' as const, identifier: item.executionId };
                    setPairs(previous => {
                      const index = previous.findIndex(pair => !pair.identifier);
                      return index < 0 ? [...previous, { ...emptyPair, ...ref }]
                        : previous.map((pair, i) => i === index ? { ...pair, ...ref } : pair);
                    });
                  }
                }}>{t('evaluation.trajectoryRunForm.selectATask')}</Button>
              </li>)}
            </ul>
            {archivable?.length === 0 && <p className="text-foreground-muted">{t('evaluation.trajectoryRunForm.thisPageHasNoExecutionsWith')}</p>}
            <div className="flex flex-wrap gap-2">
              {traceCursor && <Button type="button" size="sm" variant="outline" onClick={() => setTraceCursor(undefined)}>{t('evaluation.trajectoryRunForm.firstPage')}</Button>}
              {tracePage?.data?.nextCursor && <Button type="button" size="sm" variant="outline" onClick={() => setTraceCursor(tracePage.data?.nextCursor)}>{t('evaluation.trajectoryRunForm.loadMoreTasks')}</Button>}
            </div>
          </>}
        </div>}
        {mode === 'empty' && backend === 'independent' && <label className="grid max-w-sm gap-1">
          {t('evaluation.trajectoryRunForm.automaticallyObservedAgentOptional')}<Input name="watchedAgent" placeholder={t('evaluation.trajectoryRunForm.enterAnAgentToEvaluateIts')} />
        </label>}
      </div>

      {mode !== 'empty' && (!scoped || mode === 'pairs') && <div className="space-y-2">
        <InsightReadState state={datasetPage} loading={t('evaluation.trajectoryRunForm.loadingDatasets')} />
        {mode === 'traces' && datasetPage?.data && <>
          <p className="text-sm font-medium">{t('evaluation.trajectoryRunForm.referenceDatasetsOptional')}</p>
          {datasetPage.data.items.map(item => <label key={item.id} className="flex items-center gap-2 break-all text-sm">
            <input type="checkbox" checked={selectedDatasets.some(value => value.id === item.id)}
              onChange={event => chooseDataset(item, event.target.checked)} />
            {item.name} · {item.revision}
          </label>)}
          {!!selectedDatasets.length && <p className="text-xs text-foreground-muted">{t('evaluation.trajectoryRunForm.pinnedVersionsSelected', { length: selectedDatasets.length })}</p>}
        </>}
        {mode === 'pairs' && <>
          <label className="grid max-w-lg gap-1 text-sm">{t('evaluation.trajectoryRunForm.datasetVersion')}
            <ChoiceSelect label={t('evaluation.trajectoryRunForm.datasetVersion')} required className="w-full" value={datasetId}
              onValueChange={nextValue => {
                setDatasetId(nextValue);
                setPairs(previous => previous.map(pair => ({ ...pair, caseId: '' })));
              }}>
              <option value="">{t('evaluation.trajectoryRunForm.selectAnOption')}</option>
              {datasetPage?.data?.items.map(item => <option key={item.id} value={item.id}>{item.name} · {item.revision}</option>)}
            </ChoiceSelect>
          </label>
          {!!dataset && <InsightReadState state={cases} loading={t('evaluation.trajectoryRunForm.loadingCasesForTheSelectedVersion')} />}
          {cases?.data && <>
            {pairs.map((pair, index) => <div key={index} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <label className="grid gap-1 text-sm">{t('evaluation.trajectoryRunForm.datasetCase')}
                <ChoiceSelect label={t('evaluation.trajectoryRunForm.datasetCase')} required className="w-full" value={pair.caseId}
                  onValueChange={nextValue => setPairs(previous => previous.map((item, i) => i === index ? { ...item, caseId: nextValue } : item))}>
                  <option value="">{t('evaluation.trajectoryRunForm.selectAnOption')}</option>
                  {cases.data.cases.map(item => <option key={item.id} value={item.id}>{item.input || item.id}</option>)}
                </ChoiceSelect>
              </label>
              <div className="space-y-1">
                {backend === 'independent' && <label className="grid gap-1 text-sm">{t('evaluation.trajectoryRunForm.identifierType')}
                  <ChoiceSelect label={t('evaluation.trajectoryRunForm.identifierType')} className="w-full" value={pair.key}
                    onValueChange={nextValue => {
                      const key = nextValue === 'executionId' ? 'executionId' : 'taskId';
                      setPairs(previous => previous.map((item, i) => i === index ? { ...item, key, identifier: '' } : item));
                    }}>
                    <option value="taskId">{t('evaluation.trajectoryRunForm.executionTaskId')}</option>
                    <option value="executionId">{t('evaluation.trajectoryRunForm.executionRecordId')}</option>
                  </ChoiceSelect>
                </label>}
                <label className="grid gap-1 text-sm">{pair.key === 'taskId' ? t('evaluation.trajectoryRunForm.executionTaskId') : t('evaluation.trajectoryRunForm.executionRecordId')}
                  <Input required value={pair.identifier}
                    onChange={event => setPairs(previous => previous.map((item, i) => i === index ? { ...item, identifier: event.target.value } : item))} />
                </label>
              </div>
              <Button type="button" variant="outline" size="sm" disabled={pairs.length === 1}
                onClick={() => setPairs(previous => previous.filter((_, i) => i !== index))}>{t('evaluation.trajectoryRunForm.removePair')}</Button>
            </div>)}
            <Button type="button" variant="outline" size="sm" onClick={() => setPairs(previous => [...previous, emptyPair])}>{t('evaluation.trajectoryRunForm.addPair')}</Button>
          </>}
        </>}
        <div className="flex flex-wrap gap-2">
          {datasetCursor && <Button type="button" size="sm" variant="outline" onClick={() => { setDatasetCursor(undefined); setDatasetId(''); }}>{t('evaluation.trajectoryRunForm.firstDatasetPage')}</Button>}
          {datasetPage?.data?.nextCursor && <Button type="button" variant="outline" size="sm" onClick={() => {
            setDatasetCursor(datasetPage.data?.nextCursor); setDatasetId('');
          }}>{t('evaluation.trajectoryRunForm.loadMoreDatasets')}</Button>}
        </div>
      </div>}

      {chosenRun ? <p className="break-words text-sm text-foreground-muted">{t('evaluation.trajectoryRunForm.reuseBatchEvaluators', { value1: chosenRun.evaluatorIds.map(id => available.find(item => item.id === id)?.name ?? id).join(t('evaluation.shared.listSeparator')) })}</p> : !scoped && <fieldset className="space-y-2 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium">{t('evaluation.trajectoryRunForm.evaluators')}</legend>
          <InsightReadState state={custom} loading={t('evaluation.trajectoryRunForm.loadingCustomEvaluators')} />
          {available.map(item => <label key={item.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={evaluationIds.includes(item.id)} onChange={event => {
              const checked = event.target.checked;
              const ids = checked ? [...evaluationIds, item.id] : evaluationIds.filter(id => id !== item.id);
              setFormEvaluators(ids);
            }} />{item.name}
          </label>)}
        </fieldset>}
      <Button type="submit" disabled={append && !chosenRun}>{busy ? t('evaluation.trajectoryRunForm.submitting') : mode === 'empty' ? t('evaluation.trajectoryRunForm.createBatch') : chosenRun ? t('evaluation.trajectoryRunForm.appendAndEvaluate') : t('evaluation.trajectoryRunForm.startEvaluation')}</Button>
    </fieldset>
    {error && <p role="alert" className="text-sm text-error">{error}</p>}
  </form>;
}

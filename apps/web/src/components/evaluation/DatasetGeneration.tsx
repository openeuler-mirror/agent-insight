'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  createDatasetGenerationApi, generationRequestId, generationWindow,
  type DatasetDeletion, type GenerationConfig, type GenerationProgress,
} from '@/lib/api/dataset-generation';
import { ApiRequestError, errorMessage, localizedServiceError } from '@/lib/api/observation';
import { InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createDatasetGenerationApi();
const stageLabel = (t: Translate): Record<GenerationProgress['stage'], string> => ({
  queued: t('evaluation.datasetGeneration.queued'), read: t('evaluation.datasetGeneration.readTraces'), dedup: t('evaluation.datasetGeneration.filterAndDeduplicate'), stratify: t('evaluation.datasetGeneration.classifyTasksAndBehavior'), sample: t('evaluation.datasetGeneration.sampleForDiversity'),
  convert: t('evaluation.datasetGeneration.generateCases'), save: t('evaluation.datasetGeneration.saveDataset'), complete: t('evaluation.datasetGeneration.generationComplete'), failed: t('evaluation.datasetGeneration.generationFailed'),
});
const exclusions = (t: Translate): Record<string, string> => ({
  CONTEXT_UNCONFIRMED: t('evaluation.datasetGeneration.unableToDetermineContextDependencies'), CONTEXT_HISTORY: t('evaluation.datasetGeneration.theOriginalRequestDependsOnConversation'), CONTEXT_INPUT_LOSS: t('evaluation.datasetGeneration.missingOriginalContext'),
  INPUT_CONTENT_UNSUPPORTED: t('evaluation.datasetGeneration.theInputContainsNonTextContent'), INPUT_UNATTRIBUTED: t('evaluation.datasetGeneration.unableToDetermineTheInputSource'), ANSWER_UNATTRIBUTED: t('evaluation.datasetGeneration.unableToIdentifyTheFinalAnswer'),
  EXECUTION_NOT_SUCCESSFUL: t('evaluation.datasetGeneration.executionDidNotFinishSuccessfully'), TRUNCATED: t('evaluation.datasetGeneration.incompleteContent'), MISSING_TEXT: t('evaluation.datasetGeneration.missingQuestionOrAnswerText'),
  SOURCE_CHANGED: t('evaluation.datasetGeneration.theSourceChanged'), SOURCE_UNAVAILABLE: t('evaluation.datasetGeneration.theSourceIsUnavailable'),
});

function cleanupId(failure: unknown): string | undefined {
  if (!(failure instanceof ApiRequestError) || failure.details.code !== 'DATASET_DELETING') return;
  const details = (failure.details as { details?: unknown }).details;
  if (details && typeof details === 'object' && 'deletionId' in details && typeof details.deletionId === 'string') {
    return details.deletionId;
  }
}

function failureMessage(error: { code: string; message: string; errorId?: string; requestId?: string }) {
  return [localizedServiceError(error.code, error.message), error.code, error.errorId, error.requestId].filter(Boolean).join(' · ');
}

function useDatasetDeletion(projectId: string, onDone: () => void) {
  const [deletionId, setDeletionId] = useState<string>();
  const [status, setStatus] = useState<DatasetDeletion>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  function track(value: DatasetDeletion | undefined) {
    setError('');
    setStatus(value);
    if (!value || value.status === 'deleted') { onDone(); return; }
    setDeletionId(value.deletionId);
    setRevision(current => current + 1);
  }
  function resume(id: string) {
    setError('');
    setDeletionId(id);
    setRevision(current => current + 1);
  }

  useEffect(() => {
    if (!deletionId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll(id: string) {
      try {
        const value = await api.deletion(projectId, id, controller.signal);
        if (controller.signal.aborted) return;
        setStatus(value);
        setError(value.error ? failureMessage(value.error) : '');
        if (value.status === 'deleted') {
          setDeletionId(undefined);
          onDone();
        } else if (value.status === 'deleting') {
          timer = setTimeout(() => void poll(id), 1000);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        setError(errorMessage(failure));
        if (!(failure instanceof ApiRequestError) || failure.details.retryable) {
          timer = setTimeout(() => void poll(id), 2000);
        }
      }
    }
    void poll(deletionId);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [deletionId, projectId, revision, onDone]);

  return { track, resume, deletionId, status, error };
}

export function DeleteDataset({ projectId, id, name }: { projectId: string; id: string; name: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const onDone = useCallback(() => router.push('/dataset'), [router]);
  const cleanup = useDatasetDeletion(projectId, onDone);
  const mutation = useEvaluationMutation();
  const cleaning = Boolean(cleanup.deletionId && cleanup.status?.status !== 'cleanup_failed' && !cleanup.error);
  return <div className="space-y-1 text-sm">
    <Button type="button" variant="outline" size="sm" disabled={mutation.busy || cleaning} onClick={() => {
      if (!window.confirm(t('evaluation.datasetGeneration.deleteDataset', { name: name }))) return;
      void mutation.run('delete', async signal => {
        const result = await api.deleteDataset(projectId, id, signal);
        if (!signal.aborted) cleanup.track(result);
      });
    }}>{cleaning ? t('evaluation.datasetGeneration.cleaningUpDataset') : t('evaluation.datasetGeneration.deleteDataset2')}</Button>
    {(mutation.error || cleanup.error) && <p className="break-words text-error" role="alert">{mutation.error || cleanup.error}</p>}
  </div>;
}

function GenerationSummaryView({ value }: { value: NonNullable<GenerationProgress['summary']> }) {
  const { t } = useI18n();
  return <section className="space-y-2 rounded-md border border-border p-3 text-sm">
    <h3 className="font-medium">{t('evaluation.datasetGeneration.filteringDetails')}</h3>
    <p>{t('evaluation.datasetGeneration.readTracesExtractedValidSamplesFrom', { sourceTraces: value.sourceTraces, retainedTraces: value.retainedTraces, candidateCount: value.candidateCount })}</p>
    <p>{t('evaluation.datasetGeneration.removedDuplicates', { duplicateCount: value.duplicateCount })}{value.sampledOutCount !== null && t('evaluation.datasetGeneration.excludedCandidatesDueToTheLimit', { sampledOutCount: value.sampledOutCount })}</p>
    {!!value.exclusions.length && <ul className="space-y-1">
      {value.exclusions.map(item => <li key={item.code}>{t('evaluation.datasetGeneration.tracesTurns', { code: exclusions(t)[item.code] ?? item.code, traceCount: item.traceCount, turnCount: item.turnCount })}</li>)}
    </ul>}
  </section>;
}

function GenerationRun({ projectId, id, onDone }: { projectId: string; id: string; onDone: (config?: GenerationConfig) => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const previous = useRef<GenerationConfig | undefined>(undefined);
  const done = useCallback(() => onDone(previous.current), [onDone]);
  const cleanup = useDatasetDeletion(projectId, done);
  const mutation = useEvaluationMutation();
  const [progress, setProgress] = useState<GenerationProgress>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const resume = useRef(cleanup.resume);
  useEffect(() => { resume.current = cleanup.resume; });
  const { deletionId, error: cleanupError } = cleanup;

  useEffect(() => {
    if (deletionId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const result = await api.progress(projectId, id, controller.signal);
        if (controller.signal.aborted) return;
        setProgress(previous => ({ ...result, summary: result.summary ?? previous?.summary ?? null }));
        setError('');
        if (result.status === 'generating') timer = setTimeout(() => void poll(), 1000);
      } catch (failure) {
        if (controller.signal.aborted) return;
        const existingCleanup = cleanupId(failure);
        if (existingCleanup) { resume.current(existingCleanup); return; }
        setError(errorMessage(failure));
        if (!(failure instanceof ApiRequestError) || failure.details.retryable) {
          timer = setTimeout(() => void poll(), 2000);
        }
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, id, refresh, deletionId]);

  function cancel(returnToConfig = false) {
    if (!window.confirm(t('evaluation.datasetGeneration.cancelGenerationAndDeleteTheUnpublished'))) return;
    void mutation.run('cancel', async signal => {
      const result = await api.cancel(projectId, id, signal);
      if (!signal.aborted) {
        if (returnToConfig && progress?.generationConfig) previous.current = progress.generationConfig;
        cleanup.track(result);
      }
    });
  }

  function close(destination: string) {
    void mutation.run('release', async signal => {
      await api.releaseSummary(projectId, id, signal);
      if (!signal.aborted) router.push(destination);
    });
  }

  return <section className="max-w-3xl space-y-4 rounded-md border border-border p-4 text-sm">
    <h2 className="font-semibold">{t('evaluation.datasetGeneration.generationProgress')}</h2>
    <p className="break-all text-foreground-muted">{t('evaluation.datasetGeneration.datasetId', { id: id })}</p>
    {(mutation.error || error || cleanupError) && <p role="alert" className="break-words text-error">{mutation.error || cleanupError || error}</p>}
    {!progress && !error && !deletionId && <p role="status">{t('evaluation.datasetGeneration.loadingProgress')}</p>}
    {deletionId && cleanup.status?.status !== 'cleanup_failed' && <p role="status">{t('evaluation.datasetGeneration.cleaningUpTheUnpublishedDataset')}</p>}
    {progress && !deletionId && <>
      <p role="status">{t('evaluation.datasetGeneration.generatedCases', { value1: stageLabel(t)[progress.stage], generatedCount: progress.generatedCount })}</p>
      <progress className="w-full" aria-label={t('evaluation.datasetGeneration.generationProgress')} max={progress.totalStages} value={progress.stageIndex} />
      {progress.error && <p role="alert" className="break-words text-error">{failureMessage(progress.error)}</p>}
      {progress.summary && <GenerationSummaryView value={progress.summary} />}
    </>}
    <div className="flex flex-wrap gap-2">
      {(progress?.canCancel && !deletionId || cleanup.status?.status === 'cleanup_failed') &&
        <Button type="button" size="sm" variant="outline" disabled={mutation.busy} onClick={() => cancel()}>
          {cleanup.status?.status === 'cleanup_failed' ? t('evaluation.datasetGeneration.retryCleanup') : t('evaluation.datasetGeneration.cancelGeneration')}
        </Button>}
      {progress?.canReturn && !deletionId && <Button type="button" size="sm" variant="outline" disabled={mutation.busy}
        onClick={() => cancel(true)}>{t('evaluation.datasetGeneration.cleanUpAndReturnToSettings')}</Button>}
      {progress?.canFinish && <Button type="button" size="sm" disabled={mutation.busy}
        onClick={() => close('/dataset/' + encodeURIComponent(id))}>{t('evaluation.datasetGeneration.viewGeneratedDataset')}</Button>}
      {progress && <Button type="button" size="sm" variant="outline" disabled={mutation.busy}
        onClick={() => close('/dataset')}>{t('evaluation.datasetGeneration.returnToTheListAndClear')}</Button>}
      {error && <Button type="button" size="sm" variant="outline" disabled={mutation.busy}
        onClick={() => setRefresh(value => value + 1)}>{t('evaluation.datasetGeneration.refreshProgress')}</Button>}
    </div>
  </section>;
}

export function DatasetGeneration({ projectId, initialId }: { projectId: string; initialId?: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [datasetId, setDatasetId] = useState(initialId);
  const [days, setDays] = useState<1 | 7 | 30>(7);
  const [range, setRange] = useState(() => generationWindow(7));
  const [platform, setPlatform] = useState('');
  const [agentKey, setAgentKey] = useState('');
  const pending = useRef<GenerationConfig | undefined>(undefined);
  const [prefill, setPrefill] = useState<GenerationConfig>();
  const mutation = useEvaluationMutation();
  const read = useCallback((signal: AbortSignal) => api.options(projectId, range, platform || undefined, signal),
    [projectId, range, platform]);
  const options = useInsightRead(read, !datasetId);
  const reset = useCallback((config?: GenerationConfig) => {
    setDatasetId(undefined);
    pending.current = undefined;
    setPrefill(config);
    if (config) {
      const duration = (Date.parse(config.to) - Date.parse(config.from)) / 86_400_000;
      const nextDays = duration === 1 || duration === 30 ? duration : 7;
      setDays(nextDays);
      setRange(generationWindow(nextDays));
      setPlatform(config.platform);
      setAgentKey(config.agentKey);
    }
    router.replace('/dataset/generate');
  }, [router]);
  const available = options?.data?.agents.some(item => item.agentKey === agentKey);

  return <>
    <Link href="/dataset" className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.datasetGeneration.backToDatasets')}</Link>
    <PageHeader title={t('evaluation.datasetGeneration.generateADatasetFromTraces')} />
    {datasetId ? <GenerationRun projectId={projectId} id={datasetId} onDone={reset} /> : <form
      className="max-w-xl space-y-4 rounded-md border border-border p-4 text-sm" onSubmit={event => {
        event.preventDefault();
        if (!platform || !available) return;
        const form = new FormData(event.currentTarget);
        const name = String(form.get('name') ?? '').trim();
        const description = String(form.get('description') ?? '');
        const limit = Number(form.get('limit'));
        if (!name || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) return;
        const config = { name, description, platform, agentKey, ...range, limit };
        const current = pending.current;
        if (!current || Object.entries(config).some(([key, value]) => current[key as keyof GenerationConfig] !== value)) {
          pending.current = { ...config, requestId: generationRequestId() };
        }
        const payload = pending.current!;
        void mutation.run('generate:' + payload.requestId, async signal => {
          try {
            const result = await api.start(projectId, payload, signal);
            if (!signal.aborted) {
              setDatasetId(result.datasetId);
              router.replace('/dataset/generate?' + new URLSearchParams({ datasetId: result.datasetId }));
            }
          } catch (failure) {
            if (failure instanceof ApiRequestError && failure.details.code === 'REQUEST_EXPIRED') pending.current = undefined;
            throw failure;
          }
        });
      }}>
        <fieldset className="space-y-3" disabled={mutation.busy}>
          <label className="block">{t('evaluation.datasetGeneration.datasetName')}<Input name="name" maxLength={50} defaultValue={prefill?.name} required /></label>
          <label className="block">{t('evaluation.datasetGeneration.description')}<Input name="description" maxLength={200} defaultValue={prefill?.description} /></label>
          <div className="flex items-end gap-2">
            <label className="grid flex-1 gap-1">{t('evaluation.datasetGeneration.traceTimeRange')}
              <select className={insightSelectClass} value={days} onChange={event => {
                const duration = Number(event.target.value) as 1 | 7 | 30;
                setDays(duration); setRange(generationWindow(duration)); setAgentKey('');
              }}>
                <option value="1">{t('evaluation.datasetGeneration.lastHours')}</option><option value="7">{t('evaluation.datasetGeneration.lastDays')}</option><option value="30">{t('evaluation.datasetGeneration.lastDays2')}</option>
              </select>
            </label>
            <Button type="button" size="sm" variant="outline" onClick={() => {
              setRange(generationWindow(days)); setAgentKey('');
            }}>{t('evaluation.datasetGeneration.refreshSources')}</Button>
          </div>
          <InsightReadState state={options} loading={t('evaluation.datasetGeneration.loadingPlatformsAndAgents')} />
          <label className="grid gap-1">{t('evaluation.datasetGeneration.platform')}<select className={insightSelectClass} value={platform} required onChange={event => {
            setPlatform(event.target.value); setAgentKey('');
          }}>
            <option value="">{t('evaluation.datasetGeneration.selectAPlatform')}</option>{options?.data?.platforms.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          <label className="grid gap-1">Agent<select className={insightSelectClass} value={agentKey} required disabled={!platform} onChange={event =>
            setAgentKey(event.target.value)}>
            <option value="">{t('evaluation.datasetGeneration.selectAnAgent')}</option>{options?.data?.agents.map(item =>
              <option key={item.agentKey} value={item.agentKey}>{t('evaluation.datasetGeneration.traces', { name: item.name, traceCount: item.traceCount })}</option>)}
          </select></label>
          <label className="block">{t('evaluation.datasetGeneration.maximumCasesToGenerate')}<Input name="limit" type="number" min="1" max="500" defaultValue={prefill?.limit ?? 20} required /></label>
          <Button type="submit" size="sm" disabled={!platform || !available}>{t('evaluation.datasetGeneration.startGeneration')}</Button>
        </fieldset>
        {mutation.error && <p role="alert" className="break-words text-error">{mutation.error}</p>}
      </form>}
  </>;
}

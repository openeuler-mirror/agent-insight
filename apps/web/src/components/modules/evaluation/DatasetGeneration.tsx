'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import {
  createDatasetGenerationApi, generationRequestId, generationWindow,
  type DatasetDeletion, type GenerationConfig, type GenerationProgress,
} from '@/lib/api/modules/evaluation/dataset-generation';
import { ApiRequestError, errorMessage, localizedServiceError } from '@/lib/shared/errors/api-request';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import styles from './DatasetGeneration.module.css';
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

export function DeleteDataset({ projectId, id, name, revision }: { projectId: string; id: string; name: string; revision?: string }) {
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
        const result = await api.deleteDataset(projectId, id, signal, revision);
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

const generationStages = ['read', 'dedup', 'stratify', 'sample', 'convert', 'save'] as const;

function GenerationRun({ projectId, id, name, onDone, onClose }: {
  projectId: string; id: string; name?: string; onDone: (config?: GenerationConfig) => void; onClose?: () => void;
}) {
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

  const failed = progress?.status === 'failed';
  const published = progress?.status === 'published';

  function cancel(returnToConfig = false) {
    if (!window.confirm(t('evaluation.datasetGeneration.cancelGenerationAndDeleteTheUnpublished'))) return;
    void mutation.run('cancel', async signal => {
      const result = failed ? await api.deleteDataset(projectId, id, signal) : await api.cancel(projectId, id, signal);
      if (!signal.aborted) {
        if (returnToConfig && progress?.generationConfig) previous.current = progress.generationConfig;
        cleanup.track(result);
      }
    });
  }

  function close(destination: string) {
    function leave() {
      if (onClose && destination === '/dataset') onClose();
      else router.push(destination);
    }
    if (!published) {
      leave();
      return;
    }
    void mutation.run('release', async signal => {
      await api.releaseSummary(projectId, id, signal);
      if (!signal.aborted) leave();
    });
  }

  const completed = published ? generationStages.length :
    Math.max(0, Math.min(generationStages.length, (progress?.stageIndex ?? 0) - 1));
  return <section className="space-y-4 text-sm">
    <div className={styles.progressTitle}>
      <span>{progress?.generationConfig?.name ?? name ?? id}</span>
      {progress && <span className={`${styles.badge} ${progress.status === 'published' ? styles.success : progress.status === 'failed' ? styles.failure : styles.generating}`}>
        {t('evaluation.datasetParity.' + (progress.status === 'published' ? 'published' : progress.status === 'failed' ? 'failed' : 'generating'))}
      </span>}
    </div>
    {(mutation.error || error || cleanupError) && <p role="alert" className="break-words text-error">{mutation.error || cleanupError || error}</p>}
    {!progress && !error && !deletionId && <p role="status">{t('evaluation.datasetGeneration.loadingProgress')}</p>}
    {deletionId && cleanup.status?.status !== 'cleanup_failed' && <p role="status">{t('evaluation.datasetGeneration.cleaningUpTheUnpublishedDataset')}</p>}
    {progress && !deletionId && <>
      <p role="status">{t('evaluation.datasetGeneration.generatedCases', { value1: stageLabel(t)[progress.stage], generatedCount: progress.generatedCount })}</p>
      <div role="progressbar" aria-label={t('evaluation.datasetGeneration.generationProgress')} aria-valuemin={0}
        aria-valuemax={generationStages.length} aria-valuenow={completed} className={styles.bar}>
        <span style={{ width: `${completed / generationStages.length * 100}%`, background: progress.status === 'published' ? 'var(--success)' : 'var(--primary)' }} />
      </div>
      <ol className={styles.stages} aria-label={t('evaluation.datasetGeneration.generationProgress')}>
        {generationStages.map((stage, index) => {
          const done = index < completed;
          const current = progress.stage === stage;
          return <li key={stage} className={`${styles.stage} ${done ? styles.done : current ? styles.running : ''}`} aria-current={current ? 'step' : undefined}>
            <span className={styles.stepNumber} aria-hidden>{done ? <Check size={14} /> : index + 1}</span>
            <h3>{stageLabel(t)[stage]}</h3>
            <span className={styles.stageStatus}>{t('evaluation.datasetParity.' + (done ? 'stageComplete' : current ? 'stageRunning' : 'stageWaiting'))}</span>
          </li>;
        })}
      </ol>
      {progress.error && <p role="alert" className={styles.errorDetail}>{failureMessage(progress.error)}</p>}
      {progress.summary && <GenerationSummaryView value={progress.summary} />}
    </>}
    <footer className={styles.footer}>
      {((progress?.canCancel || failed) && !deletionId || cleanup.status?.status === 'cleanup_failed') &&
        <Button type="button" size="sm" variant="outline" disabled={mutation.busy} onClick={() => cancel()}>
          {cleanup.status?.status === 'cleanup_failed' ? t('evaluation.datasetGeneration.retryCleanup') : t('evaluation.datasetGeneration.cancelGeneration')}
        </Button>}
      {failed && progress.canReturn && !deletionId && <Button type="button" size="sm" variant="outline" disabled={mutation.busy}
        onClick={() => cancel(true)}>{t('evaluation.datasetGeneration.cleanUpAndReturnToSettings')}</Button>}
      {progress?.canFinish && <Button type="button" size="sm" disabled={mutation.busy}
        onClick={() => close('/dataset/' + encodeURIComponent(id))}>{t('evaluation.datasetGeneration.viewGeneratedDataset')}</Button>}
      {progress && <Button type="button" size="sm" variant="outline" disabled={mutation.busy}
        onClick={() => close('/dataset')}>{t(published ? 'evaluation.datasetGeneration.returnToTheListAndClear' : 'evaluation.datasetGeneration.backToDatasets')}</Button>}
      {error && <Button type="button" size="sm" variant="outline" disabled={mutation.busy}
        onClick={() => setRefresh(value => value + 1)}>{t('evaluation.datasetGeneration.refreshProgress')}</Button>}
    </footer>
  </section>;
}

export function DatasetGeneration({ projectId, initialId, initialName, initialConfig, onClose }: {
  projectId: string; initialId?: string; initialName?: string; initialConfig?: GenerationConfig; onClose?: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [datasetId, setDatasetId] = useState(initialId);
  const [days, setDays] = useState<1 | 7 | 30>(() => {
    const days = initialConfig ? (Date.parse(initialConfig.to) - Date.parse(initialConfig.from)) / 86_400_000 : 7;
    return days === 1 || days === 30 ? days : 7;
  });
  const [range, setRange] = useState(() => initialConfig ? { from: initialConfig.from, to: initialConfig.to } : generationWindow(7));
  const [platform, setPlatform] = useState(initialConfig?.platform ?? '');
  const [agentKey, setAgentKey] = useState(initialConfig?.agentKey ?? '');
  const [datasetName, setDatasetName] = useState(initialConfig?.name ?? '');
  const [limitInput, setLimitInput] = useState(String(initialConfig?.limit ?? 20));
  const pending = useRef<GenerationConfig | undefined>(undefined);
  const [prefill, setPrefill] = useState<GenerationConfig | undefined>(initialConfig);
  const mutation = useEvaluationMutation();
  const read = useCallback((signal: AbortSignal) => api.options(projectId, range, platform || undefined, signal),
    [projectId, range, platform]);
  const options = useInsightRead(read, !datasetId);
  const reset = useCallback((config?: GenerationConfig) => {
    if (onClose && !config) { onClose(); return; }
    setDatasetId(undefined);
    pending.current = undefined;
    setPrefill(config);
    setDatasetName(config?.name ?? '');
    setLimitInput(String(config?.limit ?? 20));
    if (config) {
      const duration = (Date.parse(config.to) - Date.parse(config.from)) / 86_400_000;
      const nextDays = duration === 1 || duration === 30 ? duration : 7;
      setDays(nextDays);
      setRange(generationWindow(nextDays));
      setPlatform(config.platform);
      setAgentKey(config.agentKey);
    }
    if (!onClose) router.replace('/dataset/generate');
  }, [router, onClose]);
  const available = options?.data?.agents.some(item => item.agentKey === agentKey);
  const name = datasetName.trim();
  const limit = Number(limitInput);
  const valid = Boolean(platform && available && name && name.length <= 50 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 500);

  const title = t(datasetId ? 'evaluation.datasetGeneration.generationProgress' : 'evaluation.datasetGeneration.generateADatasetFromTraces');
  const content = datasetId ? <GenerationRun projectId={projectId} id={datasetId} name={initialName} onDone={reset} onClose={onClose} /> :
    <form className="space-y-4 text-sm" onSubmit={event => {
        event.preventDefault();
        if (!valid) return;
        const description = String(new FormData(event.currentTarget).get('description') ?? '');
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
              if (!onClose) router.replace('/dataset/generate?' + new URLSearchParams({ datasetId: result.datasetId }));
            }
          } catch (failure) {
            if (failure instanceof ApiRequestError && failure.details.code === 'REQUEST_EXPIRED') pending.current = undefined;
            throw failure;
          }
        });
      }}>
        <fieldset className="space-y-3" disabled={mutation.busy}>
          <label className="block">{t('evaluation.datasetGeneration.datasetName')}
            <Input name="name" maxLength={50} value={datasetName} required onChange={event => setDatasetName(event.target.value)} />
          </label>
          <label className="block">{t('evaluation.datasetGeneration.description')}<Input name="description" maxLength={200} defaultValue={prefill?.description} /></label>
          <div className={styles.formGrid}>
            <label className="grid gap-1">{t('evaluation.datasetGeneration.platform')}
              <ChoiceSelect label={t('evaluation.datasetGeneration.platform')} className="w-full" value={platform} required
                onValueChange={nextValue => {
                  setPlatform(nextValue); setAgentKey('');
                }}>
                <option value="">{t('evaluation.datasetGeneration.selectAPlatform')}</option>{options?.data?.platforms.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </ChoiceSelect>
            </label>
            <label className="grid gap-1">{t('common.agent')}
              <ChoiceSelect label={t('common.agent')} className="w-full" value={agentKey} required disabled={!platform} onValueChange={setAgentKey}>
                <option value="">{t('evaluation.datasetGeneration.selectAnAgent')}</option>{options?.data?.agents.map(item =>
                  <option key={item.agentKey} value={item.agentKey}>{t('evaluation.datasetGeneration.traces', { name: item.name, traceCount: item.traceCount })}</option>)}
              </ChoiceSelect>
            </label>
            <label className="grid gap-1">{t('evaluation.datasetGeneration.traceTimeRange')}
              <ChoiceSelect label={t('evaluation.datasetGeneration.traceTimeRange')} className="w-full" value={days} onValueChange={nextValue => {
                const duration = Number(nextValue) as 1 | 7 | 30;
                setDays(duration); setRange(generationWindow(duration)); setAgentKey('');
              }}>
                <option value="1">{t('evaluation.datasetGeneration.lastHours')}</option><option value="7">{t('evaluation.datasetGeneration.lastDays')}</option><option value="30">{t('evaluation.datasetGeneration.lastDays2')}</option>
              </ChoiceSelect>
            </label>
            <label className="block">{t('evaluation.datasetGeneration.maximumCasesToGenerate')}
              <Input name="limit" type="number" min="1" max="500" value={limitInput} required onChange={event => setLimitInput(event.target.value)} />
            </label>
          </div>
          <InsightReadState state={options} loading={t('evaluation.datasetGeneration.loadingPlatformsAndAgents')} />
          <div>
            <h3 className="ai-section-title">{t('evaluation.datasetParity.category.ideal_output')}</h3>
            <table className="mt-2.5 w-full text-left">
              <thead><tr><th>{t('evaluation.datasetParity.fieldName')}</th><th>{t('evaluation.datasetParity.fieldType')}</th><th>{t('evaluation.datasetParity.required')}</th></tr></thead>
              <tbody>{['input', 'reference_output'].map(key => <tr key={key}><td className="py-2">{key}</td><td>String</td><td>{t('evaluation.datasetParity.yes')}</td></tr>)}</tbody>
            </table>
          </div>
        </fieldset>
        {mutation.error && <p role="alert" className="break-words text-error">{mutation.error}</p>}
        <footer className={styles.footer}>
          <button type="button" className="ai-btn-s" disabled={mutation.busy} onClick={() => {
            if (onClose) onClose(); else router.push('/dataset');
          }}>{t('common.cancel')}</button>
          <button type="submit" className="ai-btn-p" disabled={mutation.busy || !valid}>{t('evaluation.datasetGeneration.startGeneration')}</button>
        </footer>
      </form>;

  if (onClose) return <div className={styles.overlay}>
    <section role="dialog" aria-modal="true" aria-labelledby="dataset-generation-title"
      className={`ai-card ${styles.dialog} ${datasetId ? styles.progressDialog : ''}`}>
      <header className={styles.header}><h2 id="dataset-generation-title" className="ai-section-title">{title}</h2></header>
      <div className={styles.body}>{content}</div>
    </section>
  </div>;

  return <>
    <Link href="/dataset" className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.datasetGeneration.backToDatasets')}</Link>
    <PageHeader title={title} />
    <div className={`ai-card ${styles.dialog} ${datasetId ? styles.progressDialog : ''}`}><div className={styles.body}>{content}</div></div>
  </>;
}

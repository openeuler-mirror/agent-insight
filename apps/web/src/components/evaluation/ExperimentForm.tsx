'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ExperimentAdvancedTarget } from './ExperimentAdvancedTarget';
import { ExperimentTraceFilter, type ExperimentTraceFilters } from './ExperimentTraceFilter';
import { createEvaluationRequests, type DeviceSelection } from '@/lib/api/evaluation-requests';
import { BenchmarkExperimentForm } from './BenchmarkExperimentForm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createEvaluationClient } from '@/lib/api/evaluation';
import type {
  DatasetSummary, DatasetVersion, EvaluatorDescriptor, EvaluatorRef,
  ExecutionTarget, ExperimentDraft, ExperimentEvidence, ExperimentPlan,
} from '@/lib/api/evaluation';
import { createObservationClient, errorMessage } from '@/lib/api/observation';
import type { ObservationSpan, TraceDetail, TraceSummary } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';

const api = createEvaluationClient();
const observation = createObservationClient();
const requests = createEvaluationRequests();
const selectStyle = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';

function outputOf(span: ObservationSpan): unknown {
  const { attributes } = span;
  if (attributes.output !== null && attributes.output !== undefined) return attributes.output;
  if (attributes.role === 'assistant' || attributes.role === 'tool') return attributes.content;
  return undefined;
}

export function SpanPicker({ projectId, item, traces, onChange }: {
  projectId: string;
  item: DatasetVersion['cases'][number];
  traces: TraceSummary[];
  onChange: (evidence?: ExperimentEvidence) => void;
}) {
  const { t } = useI18n();
  const [traceId, setTraceId] = useState('');
  const [detail, setDetail] = useState<TraceDetail>();
  const [spanId, setSpanId] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const traceInputId = useId();
  const spanInputId = useId();

  useEffect(() => {
    if (!traceId) return;
    const active = new AbortController();
    setLoading(true);
    observation.detail(projectId, traceId, active.signal).then(value => {
      if (!active.signal.aborted) setDetail(value);
    }).catch(failure => {
      if (!active.signal.aborted) setError(errorMessage(failure));
    }).finally(() => {
      if (!active.signal.aborted) setLoading(false);
    });
    return () => active.abort();
  }, [projectId, traceId]);

  const spans = detail?.traceId === traceId
    ? detail.spans.filter(span => outputOf(span) !== null && outputOf(span) !== undefined)
    : [];
  const selected = spans.find(span => span.spanId === spanId);
  const preview = selected ? JSON.stringify(outputOf(selected), null, 2) : undefined;

  return (
    <li className="space-y-2 rounded-md border border-border p-3">
      <p className="break-words text-sm font-medium">{item.input || item.id}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 text-sm">
          <label htmlFor={traceInputId}>Trace</label>
          <select id={traceInputId} className={selectStyle} value={traceId} onChange={event => {
            setTraceId(event.target.value);
            setDetail(undefined);
            setSpanId('');
            setError('');
            setLoading(Boolean(event.target.value));
            onChange();
          }}>
            <option value="">{t('evaluation.experimentForm.noTrace')}</option>
            {traces.map(trace => <option key={trace.traceId} value={trace.traceId}>{trace.name} · {trace.traceId}</option>)}
          </select>
        </div>
        <div className="space-y-1 text-sm">
          <label htmlFor={spanInputId}>{t('evaluation.experimentForm.outputSpan')}</label>
          <select id={spanInputId} className={selectStyle} value={spanId} disabled={!spans.length} onChange={event => {
            const id = event.target.value;
            setSpanId(id);
            onChange(id && detail ? { caseId: item.id, traceId, revision: detail.revision, spanId: id } : undefined);
          }}>
            <option value="">{loading ? t('evaluation.experimentForm.loading') : t('evaluation.experimentForm.selectAnOutput')}</option>
            {spans.map(span => <option key={span.spanId} value={span.spanId}>{span.name} · {span.spanId}</option>)}
          </select>
        </div>
      </div>
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      {detail && !spans.length && <p className="text-xs text-foreground-muted">{t('evaluation.experimentForm.thisTraceHasNoOutputSpans')}</p>}
      {preview !== undefined && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-background-secondary p-2 text-xs">{preview}</pre>}
    </li>
  );
}

export function ExperimentForm({ projectId, initialDataset }: {
  projectId: string;
  initialDataset?: { id: string; revision?: string };
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [assets, setAssets] = useState<{
    datasets: DatasetSummary[];
    nextDatasetCursor?: string;
    evaluators: EvaluatorDescriptor[];
    targets: ExecutionTarget[];
  }>();
  const [datasetId, setDatasetId] = useState(initialDataset?.id ?? '');
  const [pinnedRevision, setPinnedRevision] = useState(initialDataset?.revision);
  const [dataset, setDataset] = useState<DatasetVersion>();
  const [mode, setMode] = useState<'score_only' | 'execute_then_score'>('score_only');
  const [refs, setRefs] = useState<EvaluatorRef[]>([]);
  const [target, setTarget] = useState('');
  const [advancedTarget, setAdvancedTarget] = useState<{ targetKey: string; selection: DeviceSelection }>();
  const [traceFilters, setTraceFilters] = useState<ExperimentTraceFilters>();
  const [tracePage, setTracePage] = useState<{ items: TraceSummary[]; nextCursor?: string }>();
  const [traceError, setTraceError] = useState('');
  const [loadingTraces, setLoadingTraces] = useState(false);
  const [mappings, setMappings] = useState<ReadonlyMap<string, ExperimentEvidence>>(() => new Map());
  const [error, setError] = useState('');
  const [datasetError, setDatasetError] = useState('');
  const [loadingDatasets, setLoadingDatasets] = useState(false);
  const [saving, setSaving] = useState(false);
  const creation = useRef<{ content: string; key: string }>(undefined);
  const pending = useRef<AbortController>(undefined);
  const datasetsRequest = useRef<AbortController>(undefined);
  const tracesRequest = useRef<AbortController>(undefined);

  useEffect(() => {
    const active = new AbortController();
    Promise.all([
      api.list(projectId, undefined, active.signal),
      api.listEvaluators(projectId, active.signal),
      api.listExecutionTargets(projectId, active.signal),
    ]).then(([datasets, evaluators, targets]) => {
      if (!active.signal.aborted) setAssets({
        datasets: datasets.items, nextDatasetCursor: datasets.nextCursor,
        evaluators: evaluators.items, targets: targets.items,
      });
    }).catch(failure => { if (!active.signal.aborted) setError(errorMessage(failure)); });
    return () => {
      active.abort();
      pending.current?.abort();
      datasetsRequest.current?.abort();
      tracesRequest.current?.abort();
    };
  }, [projectId]);

  const revision = pinnedRevision ?? assets?.datasets.find(item => item.id === datasetId)?.revision;
  useEffect(() => {
    if (!datasetId) return;
    const active = new AbortController();
    api.get(projectId, datasetId, revision, active.signal).then(item => {
      if (!active.signal.aborted) setDataset(item);
    }).catch(failure => { if (!active.signal.aborted) setDatasetError(errorMessage(failure)); });
    return () => active.abort();
  }, [projectId, datasetId, revision]);

  useEffect(() => {
    if (mode !== 'score_only') return;
    const active = new AbortController();
    setLoadingTraces(true);
    setTraceError('');
    const source = traceFilters ? requests.traces(projectId, traceFilters, undefined, active.signal) : observation.list(projectId, active.signal);
    source.then(page => {
      if (!active.signal.aborted) setTracePage(page);
    }).catch(failure => {
      if (!active.signal.aborted) setTraceError(errorMessage(failure));
    }).finally(() => {
      if (!active.signal.aborted) setLoadingTraces(false);
    });
    return () => {
      active.abort();
      tracesRequest.current?.abort();
    };
  }, [projectId, mode, traceFilters]);

  async function loadMoreDatasets() {
    const cursor = assets?.nextDatasetCursor;
    if (!cursor || loadingDatasets) return;
    const active = new AbortController();
    datasetsRequest.current = active;
    setLoadingDatasets(true);
    setDatasetError('');
    try {
      const page = await api.list(projectId, cursor, active.signal);
      if (!active.signal.aborted) setAssets(previous => previous && ({
        ...previous,
        datasets: [...previous.datasets, ...page.items],
        nextDatasetCursor: page.nextCursor,
      }));
    } catch (failure) {
      if (!active.signal.aborted) setDatasetError(errorMessage(failure));
    } finally {
      if (!active.signal.aborted) setLoadingDatasets(false);
    }
  }

  async function loadMoreTraces() {
    const cursor = tracePage?.nextCursor;
    if (!cursor || loadingTraces) return;
    const active = new AbortController();
    tracesRequest.current = active;
    setLoadingTraces(true);
    setTraceError('');
    try {
      const page = traceFilters
        ? await requests.traces(projectId, traceFilters, cursor, active.signal)
        : await observation.list(projectId, active.signal, cursor);
      if (!active.signal.aborted) setTracePage(previous => ({
        items: [...(previous?.items ?? []), ...page.items],
        nextCursor: page.nextCursor,
      }));
    } catch (failure) {
      if (!active.signal.aborted) setTraceError(errorMessage(failure));
    } finally {
      if (!active.signal.aborted) setLoadingTraces(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    setError('');
    if (!dataset || dataset.id !== datasetId || dataset.datasetKind === 'benchmark' || !refs.length) {
      setError(t('evaluation.experimentForm.selectADatasetAndAtLeast'));
      return;
    }
    const evidence = dataset.cases.flatMap(item => {
      const selected = mappings.get(item.id);
      return selected ? [selected] : [];
    });
    if (mode === 'score_only' && (evidence.length < 1 || evidence.length > 100)) {
      setError(t('evaluation.experimentForm.selectTraceOutputsForToCases'));
      return;
    }
    if (mode === 'execute_then_score' && ((!target && !advancedTarget) || dataset.caseCount < 1 || dataset.caseCount > 100)) {
      setError(t('evaluation.experimentForm.selectAnExecutionTargetAndA'));
      return;
    }
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) {
      setError(t('evaluation.experimentForm.enterAnExperimentName'));
      return;
    }
    const base = { dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, evaluators: refs };
    const plan: ExperimentPlan = mode === 'score_only'
      ? { ...base, mode, evidence }
      : advancedTarget
        ? { ...base, mode: 'device_execute_then_score', executionTarget: advancedTarget.targetKey, deviceSelection: advancedTarget.selection }
        : { ...base, mode, executionTarget: target };
    const draft: ExperimentDraft = { name, plan };
    const content = JSON.stringify(draft);
    if (creation.current?.content !== content) creation.current = { content, key: crypto.randomUUID() };
    const active = new AbortController();
    pending.current = active;
    setSaving(true);
    try {
      const saved = await api.createExperiment(projectId, draft, creation.current.key, active.signal);
      if (!active.signal.aborted) router.push(`/experiments/${encodeURIComponent(saved.id)}`);
    } catch (failure) {
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) setSaving(false);
    }
  }

  if (!assets) {
    return error ? <p role="alert" className="break-words text-sm text-error">{error}</p>
      : <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentForm.loadingExperimentConfiguration')}</p>;
  }

  const selectedDataset = assets.datasets.find(item => item.id === datasetId);
  const datasetFields = <>
    <label className="block space-y-1 text-sm">{t('evaluation.experimentForm.datasetVersion')}
      <select className={selectStyle} value={datasetId} onChange={event => {
        setDataset(undefined);
        setDatasetError('');
        setMappings(new Map());
        setAdvancedTarget(undefined);
        setPinnedRevision(undefined);
        setDatasetId(event.target.value);
      }} required>
        <option value="">{t('evaluation.experimentForm.selectADataset')}</option>
        {datasetId && !selectedDataset && <option value={datasetId}>{dataset?.name ?? datasetId} · v{dataset?.revision ?? revision ?? t('evaluation.experimentForm.latest')}</option>}
        {assets.datasets.map(item => <option key={item.id} value={item.id}>
          {item.name} · v{item.id === datasetId && pinnedRevision ? pinnedRevision : item.revision}{item.datasetKind === 'benchmark' ? ' · Benchmark' : ''}
        </option>)}
      </select>
    </label>
    {!assets.datasets.length && <Link href="/dataset/new" className="text-sm text-primary hover:underline">{t('evaluation.experimentForm.createDataset')}</Link>}
    {assets.nextDatasetCursor && <Button type="button" variant="outline" size="sm" disabled={loadingDatasets}
      onClick={() => void loadMoreDatasets()}>{t('evaluation.experimentForm.loadMoreDatasets')}</Button>}
    {datasetError && <p role="alert" className="break-words text-sm text-error">{datasetError}</p>}
  </>;
  if (dataset?.datasetKind === 'benchmark' && dataset.id === datasetId) {
    return <BenchmarkExperimentForm key={dataset.id + '@' + dataset.revision} projectId={projectId} dataset={dataset} evaluators={assets.evaluators}>
      {datasetFields}
    </BenchmarkExperimentForm>;
  }

  return (
    <form className="max-w-4xl space-y-4 rounded-lg border border-border bg-background p-5" onSubmit={submit}>
      <fieldset disabled={saving} className="space-y-4">
        <label className="block space-y-1 text-sm">{t('evaluation.experimentForm.experimentName')}
          <Input name="name" required maxLength={100} />
        </label>
        {datasetFields}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('evaluation.experimentForm.evaluatorsUpTo')}</legend>
          {assets.evaluators.map(({ key, version }) => {
            const checked = refs.some(ref => ref.key === key && ref.version === version);
            return (
              <label key={key + '@' + version} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={checked} disabled={!checked && refs.length >= 3} onChange={event => {
                  const checked = event.target.checked;
                  setRefs(previous => checked
                    ? [...previous, { key, version }]
                    : previous.filter(ref => ref.key !== key || ref.version !== version));
                }} />
                {key} · {version}
              </label>
            );
          })}
        </fieldset>
        <label className="block space-y-1 text-sm">{t('evaluation.experimentForm.runMode')}
          <select className={selectStyle} value={mode} onChange={event => {
            setMappings(new Map());
            setAdvancedTarget(undefined);
            setMode(event.target.value === 'execute_then_score' ? 'execute_then_score' : 'score_only');
          }}>
            <option value="score_only">{t('evaluation.experimentForm.scoreExistingTraces')}</option>
            <option value="execute_then_score">{t('evaluation.experimentForm.runAndScore')}</option>
          </select>
        </label>
        {mode === 'execute_then_score' && !assets.targets.length && <p className="text-xs text-foreground-muted">{t('evaluation.experimentForm.noExecutionTargetsAreConfiguredFor')}</p>}
        {mode === 'execute_then_score' && <>
          <label className="block space-y-1 text-sm">{t('evaluation.experimentForm.executionTarget')}
            <select className={selectStyle} value={target} onChange={event => setTarget(event.target.value)} required={!advancedTarget}>
              <option value="">{t('evaluation.experimentForm.selectAnExecutionTarget')}</option>
              {assets.targets.map(item => <option key={item.key} value={item.key}>
                {item.key === 'device' ? t('evaluation.experimentForm.deviceOpencode') : item.key} · {item.version}
              </option>)}
            </select>
          </label>
          <ExperimentAdvancedTarget key={dataset?.datasetKind ?? 'default'} projectId={projectId}
            reliability={dataset?.datasetKind === 'reliability'} onChange={value => {
              setAdvancedTarget(value);
              if (value) setTarget('');
            }} />
        </>}
        {mode === 'score_only' && dataset && (
          <section className="space-y-2" aria-label={t('evaluation.experimentForm.selectTraceOutputsForCases')}>
            <h2 className="text-sm font-medium">{t('evaluation.experimentForm.casesAndTraceOutputs')}</h2>
            <p className="text-xs text-foreground-muted">{t('evaluation.experimentForm.linkToCasesScoringUsesThe')}</p>
            <ExperimentTraceFilter loading={loadingTraces} onApply={setTraceFilters} />
            {traceError && <p role="alert" className="break-words text-sm text-error">{traceError}</p>}
            {loadingTraces && <p role="status" className="text-xs text-foreground-muted">{t('evaluation.experimentForm.loadingTraces')}</p>}
            {!loadingTraces && tracePage?.items.length === 0 &&
              <Link className="text-sm text-primary hover:underline" href="/trace">{t('evaluation.experimentForm.importATraceFirst')}</Link>}
            <ul className="space-y-2">
              {dataset.cases.map(item => <SpanPicker key={dataset.id + '@' + dataset.revision + ':' + item.id}
                projectId={projectId} item={item} traces={tracePage?.items ?? []} onChange={value => setMappings(previous => {
                  const next = new Map(previous);
                  if (value) next.set(item.id, value);
                  else next.delete(item.id);
                  return next;
                })} />)}
            </ul>
            {tracePage?.nextCursor && <Button type="button" variant="outline" size="sm" disabled={loadingTraces}
              onClick={() => void loadMoreTraces()}>{t('evaluation.experimentForm.loadMoreTraces')}</Button>}
          </section>
        )}
        {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
        <Button type="submit" disabled={!dataset || !refs.length || saving}>{saving ? t('evaluation.experimentForm.creating') : t('evaluation.experimentForm.createExperiment')}</Button>
      </fieldset>
    </form>
  );
}

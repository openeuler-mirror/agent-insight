'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createEvaluationClient } from '@/lib/api/evaluation';
import type {
  DatasetSummary, DatasetVersion, EvaluatorDescriptor, EvaluatorRef,
  ExecutionTarget, ExperimentDraft, ExperimentEvidence, ExperimentPlan,
} from '@/lib/api/evaluation';
import { createObservationClient, errorMessage } from '@/lib/api/observation';
import type { ObservationSpan, TraceDetail, TraceSummary } from '@/lib/api/observation';

const api = createEvaluationClient();
const observation = createObservationClient();
const selectStyle = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';

function outputOf(span: ObservationSpan): unknown {
  const { attributes } = span;
  if (attributes.output !== null && attributes.output !== undefined) return attributes.output;
  if (attributes.role === 'assistant' || attributes.role === 'tool') return attributes.content;
  return undefined;
}

function SpanPicker({ projectId, item, traces, onChange }: {
  projectId: string;
  item: DatasetVersion['cases'][number];
  traces: TraceSummary[];
  onChange: (evidence?: ExperimentEvidence) => void;
}) {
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
            <option value="">不关联</option>
            {traces.map(trace => <option key={trace.traceId} value={trace.traceId}>{trace.name} · {trace.traceId}</option>)}
          </select>
        </div>
        <div className="space-y-1 text-sm">
          <label htmlFor={spanInputId}>输出 Span</label>
          <select id={spanInputId} className={selectStyle} value={spanId} disabled={!spans.length} onChange={event => {
            const id = event.target.value;
            setSpanId(id);
            onChange(id && detail ? { caseId: item.id, traceId, revision: detail.revision, spanId: id } : undefined);
          }}>
            <option value="">{loading ? '正在读取…' : '选择输出'}</option>
            {spans.map(span => <option key={span.spanId} value={span.spanId}>{span.name} · {span.spanId}</option>)}
          </select>
        </div>
      </div>
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      {detail && !spans.length && <p className="text-xs text-foreground-muted">该 Trace 没有可用于评分的输出 Span。</p>}
      {preview !== undefined && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-background-secondary p-2 text-xs">{preview}</pre>}
    </li>
  );
}

export function ExperimentForm({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [assets, setAssets] = useState<{
    datasets: DatasetSummary[];
    nextDatasetCursor?: string;
    evaluators: EvaluatorDescriptor[];
    targets: ExecutionTarget[];
  }>();
  const [datasetId, setDatasetId] = useState('');
  const [dataset, setDataset] = useState<DatasetVersion>();
  const [mode, setMode] = useState<ExperimentPlan['mode']>('score_only');
  const [refs, setRefs] = useState<EvaluatorRef[]>([]);
  const [target, setTarget] = useState('');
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

  const revision = assets?.datasets.find(item => item.id === datasetId)?.revision;
  useEffect(() => {
    if (!datasetId || !revision) return;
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
    observation.list(projectId, active.signal).then(page => {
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
  }, [projectId, mode]);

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
      const page = await observation.list(projectId, active.signal, cursor);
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
    if (!dataset || dataset.id !== datasetId || !refs.length) {
      setError('请选择评测集和评估器。');
      return;
    }
    const evidence = dataset.cases.flatMap(item => {
      const selected = mappings.get(item.id);
      return selected ? [selected] : [];
    });
    if (mode === 'score_only' && (evidence.length < 1 || evidence.length > 100)) {
      setError('请为 1 至 100 个用例选择 Trace 输出。');
      return;
    }
    if (mode === 'execute_then_score' && (!target || dataset.caseCount < 1 || dataset.caseCount > 100)) {
      setError('请选择执行目标，并使用包含 1 至 100 个用例的评测集。');
      return;
    }
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) {
      setError('请输入实验名称。');
      return;
    }
    const base = { dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, evaluators: refs };
    const plan: ExperimentPlan = mode === 'score_only'
      ? { ...base, mode, evidence }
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
      : <p role="status" className="text-sm text-foreground-muted">正在加载实验配置…</p>;
  }

  return (
    <form className="max-w-4xl space-y-4 rounded-lg border border-border bg-background p-5" onSubmit={submit}>
      <fieldset disabled={saving} className="space-y-4">
        <label className="block space-y-1 text-sm">实验名称
          <Input name="name" required maxLength={100} />
        </label>
        <label className="block space-y-1 text-sm">评测集版本
          <select className={selectStyle} value={datasetId} onChange={event => {
            setDataset(undefined);
            setDatasetError('');
            setMappings(new Map());
            setDatasetId(event.target.value);
          }} required>
            <option value="">选择评测集</option>
            {assets.datasets.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision} · {item.caseCount} 个用例</option>)}
          </select>
        </label>
        {!assets.datasets.length && <Link href="/dataset/new" className="text-sm text-primary hover:underline">创建评测集</Link>}
        {assets.nextDatasetCursor && <Button type="button" variant="outline" size="sm" disabled={loadingDatasets}
          onClick={() => void loadMoreDatasets()}>加载更多评测集</Button>}
        {datasetError && <p role="alert" className="break-words text-sm text-error">{datasetError}</p>}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">评估器（最多 3 项）</legend>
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
        <label className="block space-y-1 text-sm">运行模式
          <select className={selectStyle} value={mode} onChange={event => {
            setMappings(new Map());
            setMode(event.target.value === 'execute_then_score' ? 'execute_then_score' : 'score_only');
          }}>
            <option value="score_only">已有 Trace 评分</option>
            <option value="execute_then_score" disabled={!assets.targets.length}>执行后评分</option>
          </select>
        </label>
        {!assets.targets.length && <p className="text-xs text-foreground-muted">平台当前未配置实验执行目标。</p>}
        {mode === 'execute_then_score' && (
          <label className="block space-y-1 text-sm">执行目标
            <select className={selectStyle} value={target} onChange={event => setTarget(event.target.value)} required>
              <option value="">选择执行目标</option>
              {assets.targets.map(item => <option key={item.key} value={item.key}>{item.key} · {item.version}</option>)}
            </select>
          </label>
        )}
        {mode === 'score_only' && dataset && (
          <section className="space-y-2" aria-label="为用例选择 Trace 输出">
            <h2 className="text-sm font-medium">用例与 Trace 输出</h2>
            <p className="text-xs text-foreground-muted">关联 1 至 100 个用例。评分使用所选 Span 的固定版本输出。</p>
            {traceError && <p role="alert" className="break-words text-sm text-error">{traceError}</p>}
            {loadingTraces && <p role="status" className="text-xs text-foreground-muted">正在加载 Trace…</p>}
            {!loadingTraces && tracePage?.items.length === 0 &&
              <Link className="text-sm text-primary hover:underline" href="/trace">先导入 Trace</Link>}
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
              onClick={() => void loadMoreTraces()}>加载更多 Trace</Button>}
          </section>
        )}
        {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
        <Button type="submit" disabled={!dataset || !refs.length || saving}>{saving ? '正在创建…' : '创建实验'}</Button>
      </fieldset>
    </form>
  );
}

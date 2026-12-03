'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createDatasetBackflowClient, traceCaseSourceKey } from '@/lib/api/dataset-backflow';
import type { BackflowDraft, BackflowDraftBatch, BackflowField, BackflowFieldMapping, BackflowResult, BackflowTarget, TraceCaseSource } from '@/lib/api/dataset-backflow';
import { createEvaluationClient, type DatasetSummary } from '@/lib/api/evaluation';
import { errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createDatasetBackflowClient();
const datasets = createEvaluationClient();
const control = 'w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground';
function suggestedMapping(key: string): BackflowFieldMapping {
  switch (key.toLowerCase()) {
    case 'input': return { key, source: 'input' };
    case 'output':
    case 'expected_output':
    case 'expectedoutput':
    case 'reference_output': return { key, source: 'output' };
    case 'trace':
    case 'trajectory': return { key, source: 'trace' };
    default: return { key, source: 'none' };
  }
}

function readMappings(t: Translate, text: string) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = undefined; }
  if (!Array.isArray(value) || value.some(mapping => !mapping || typeof mapping.key !== 'string' || !mapping.key ||
    !['input', 'output', 'trace', 'none'].includes(mapping.source))) {
    throw new Error(t('evaluation.traceDatasetBackflow.enterFieldMappingsAsAJson') + ' · WEB_DATASET_BACKFLOW_MAPPING');
  }
  return value as BackflowFieldMapping[];
}

function jsonObject(t: Translate, text: string, label: string) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = undefined; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(t('evaluation.traceDatasetBackflow.labelRequiresJsonObject', { label }) + ' · WEB_DATASET_BACKFLOW_JSON');
  }
  return value as Record<string, unknown>;
}

function readFields(t: Translate, text: string) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = undefined; }
  if (!Array.isArray(value) || value.some(field => !field || typeof field.key !== 'string' || !field.key ||
    typeof field.label !== 'string' || !['text', 'number', 'boolean', 'json'].includes(field.type))) {
    throw new Error(t('evaluation.traceDatasetBackflow.enterFieldDefinitionsAsAJson') + ' · WEB_DATASET_BACKFLOW_FIELDS');
  }
  return value as BackflowField[];
}

export function TraceDatasetBackflow({ projectId, sources, presentation = 'inline', onSaved }: {
  projectId: string;
  sources: readonly TraceCaseSource[];
  presentation?: 'inline' | 'dialog';
  onSaved?: () => void;
}) {
  const { t } = useI18n();
  const defaultFields: BackflowField[] = [
    { key: 'input', label: t('evaluation.traceDatasetBackflow.input'), type: 'text' },
    { key: 'output', label: t('evaluation.traceDatasetBackflow.actualOutput'), type: 'text' },
    { key: 'trace', label: 'Trace', type: 'json' },
  ];
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [drafts, setDrafts] = useState<BackflowDraft[]>();
  const [failedDrafts, setFailedDrafts] = useState<BackflowDraftBatch['failures']>([]);
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [datasetId, setDatasetId] = useState('');
  const [existingFields, setExistingFields] = useState<BackflowField[]>([]);
  const [list, setList] = useState<{ items: DatasetSummary[]; nextCursor?: string }>();
  const [result, setResult] = useState<BackflowResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(presentation === 'dialog');
  const controller = useRef<AbortController>(undefined);
  const saveRequest = useRef<{ fingerprint: string; key: string }>(undefined);
  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (presentation !== 'dialog') return;
    const active = new AbortController();
    async function prepare() {
      try {
        if (sources.length < 1 || sources.length > 100) {
          throw new Error(t('evaluation.traceDatasetBackflow.selectToTracesAtATime') + ' · WEB_DATASET_BACKFLOW_COUNT');
        }
        const output = await api.traceDrafts(projectId, sources, active.signal);
        if (!active.signal.aborted) showDrafts(output);
      } catch (failure) {
        if (!active.signal.aborted) setError(errorMessage(failure));
      } finally {
        if (!active.signal.aborted) setPreparing(false);
      }
    }
    void prepare();
    return () => active.abort();
  }, [presentation, projectId, sources, t]);

  function showDrafts(output: BackflowDraftBatch) {
    setDrafts(output.drafts.length ? output.drafts : undefined);
    setFailedDrafts(output.failures);
    setEdited(Object.fromEntries(output.drafts.map(item => [traceCaseSourceKey(item.source), JSON.stringify(item.values, null, 2)])));
    setResult(undefined);
  }

  async function perform(run: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setBusy(true);
    setError('');
    try { await run(active.signal); }
    catch (failure) { if (!active.signal.aborted) setError(errorMessage(failure)); }
    finally {
      controller.current = undefined;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  function createDrafts() {
    if (sources.length < 1 || sources.length > 100) {
      setError(t('evaluation.traceDatasetBackflow.selectToTracesAtATime') + ' · WEB_DATASET_BACKFLOW_COUNT');
      return;
    }
    void perform(async signal => {
      const output = await api.traceDrafts(projectId, sources, signal);
      if (!signal.aborted) showDrafts(output);
    });
  }

  function loadDatasets(cursor?: string) {
    void perform(async signal => {
      const page = await datasets.list(projectId, cursor, signal);
      if (signal.aborted) return;
      const selectable = page.items.filter(item => !item.readOnly && item.datasetKind !== 'benchmark' && item.generationSource !== 'trace');
      setList(previous => ({ items: cursor ? [...(previous?.items ?? []), ...selectable] : selectable, nextCursor: page.nextCursor }));
    });
  }

  function applyMappings(fields: BackflowField[]) {
    const mappings = fields.map(field => suggestedMapping(field.key));
    setEdited(Object.fromEntries((drafts ?? []).map(draft => {
      const values = Object.fromEntries(mappings.filter(item => item.source !== 'none')
        .map(item => [item.key, draft.values[item.source]]));
      return [traceCaseSourceKey(draft.source), JSON.stringify(values, null, 2)];
    })));
  }

  function selectExisting(id: string) {
    setDatasetId(id);
    setExistingFields([]);
    const dataset = list?.items.find(item => item.id === id);
    if (!dataset) return;
    void perform(async signal => {
      const value = await datasets.get(projectId, id, dataset.revision, signal);
      if (!signal.aborted) {
        setExistingFields(value.fields);
        applyMappings(value.fields);
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!drafts?.length) return;
    const form = new FormData(event.currentTarget);
    void perform(async signal => {
      const fields = readFields(t, String(form.get('fields') ?? '[]'));
      let target: BackflowTarget;
      if (mode === 'existing') {
        const dataset = list?.items.find(item => item.id === datasetId);
        if (!dataset) throw new Error(t('evaluation.traceDatasetBackflow.selectAnExistingWritableDataset') + ' · WEB_DATASET_BACKFLOW_TARGET');
        target = { mode, datasetId, revision: dataset.revision, newFields: fields };
      } else {
        const name = String(form.get('name') ?? '').trim();
        if (!name) throw new Error(t('evaluation.traceDatasetBackflow.enterTheDatasetName') + ' · WEB_DATASET_BACKFLOW_NAME');
        target = { mode, name, description: String(form.get('description') ?? '').trim(), fields };
      }
      const mappings = readMappings(t, String(form.get('mappings') ?? '[]'));
      const cases = drafts.map(item => ({
        source: item.source, values: jsonObject(t, edited[traceCaseSourceKey(item.source)] ?? '{}', t('evaluation.traceDatasetBackflow.caseData')),
      }));
      const fingerprint = JSON.stringify({ target, cases, mappings });
      if (saveRequest.current?.fingerprint !== fingerprint) saveRequest.current = { fingerprint, key: crypto.randomUUID() };
      const saved = await api.save(projectId, target, cases, mappings, saveRequest.current.key, signal);
      if (!signal.aborted) {
        setResult(saved);
        onSaved?.();
      }
    });
  }

  const body = <>
    {preparing && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.traceDatasetBackflow.readingTrace')}</p>}
    {failedDrafts.length > 0 && <div role="alert" className="space-y-1 rounded-md border border-border p-2 text-sm text-error">
      <p>{t('evaluation.traceDatasetBackflow.skippedDrafts', { count: failedDrafts.length })}</p>
      <ul className="max-h-40 list-inside list-disc space-y-1 overflow-y-auto overscroll-contain break-all text-xs">
        {failedDrafts.map(({ source, error }, index) => {
          const key = traceCaseSourceKey(source);
          return <li key={key + ':' + index}>{key} · {errorMessage(error)}</li>;
        })}
      </ul>
    </div>}
    {!drafts && !preparing && <Button type="button" size="sm" variant="outline" onClick={createDrafts} disabled={busy || !sources.length}>
      {busy ? t('evaluation.traceDatasetBackflow.readingTrace') : t('evaluation.traceDatasetBackflow.generateDraftCases')}
    </Button>}
    {drafts && <form className="space-y-3" onSubmit={submit}>
      <fieldset className="space-y-3" disabled={busy || !!result}>
        <label className="block space-y-1 text-sm">{t('evaluation.traceDatasetBackflow.saveMode')}
          <select className={control} value={mode} onChange={event => {
            const next = event.target.value === 'existing' ? 'existing' : 'new';
            setMode(next);
            if (next === 'existing' && !list) loadDatasets();
            applyMappings(next === 'new' ? defaultFields : existingFields);
          }}>
            <option value="new">{t('evaluation.traceDatasetBackflow.createDataset')}</option><option value="existing">{t('evaluation.traceDatasetBackflow.appendToAnExistingDataset')}</option>
          </select>
        </label>
        {mode === 'new' ? <>
          <label className="block space-y-1 text-sm">{t('evaluation.traceDatasetBackflow.datasetName')}<Input name="name" required maxLength={100} /></label>
          <label className="block space-y-1 text-sm">{t('evaluation.traceDatasetBackflow.description')}<Input name="description" maxLength={2000} /></label>
        </> : <>
          <label className="block space-y-1 text-sm">{t('evaluation.traceDatasetBackflow.datasets')}<select className={control} value={datasetId} required
            onChange={event => selectExisting(event.target.value)}>
            <option value="">{t('evaluation.traceDatasetBackflow.selectADataset')}</option>
            {list?.items.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
          </select></label>
          {list?.nextCursor && <Button type="button" size="sm" variant="outline" onClick={() => loadDatasets(list.nextCursor)}>{t('evaluation.traceDatasetBackflow.loadMoreDatasets')}</Button>}
        </>}
        <label className="block space-y-1 text-sm">{mode === 'new' ? t('evaluation.traceDatasetBackflow.fieldDefinitions') : t('evaluation.traceDatasetBackflow.newFieldsExistingFieldsCanBe')}
          <textarea key={mode} className={control} name="fields" rows={4} defaultValue={JSON.stringify(mode === 'new' ? defaultFields : [], null, 2)} />
        </label>
        <label className="block space-y-1 text-sm">{t('evaluation.traceDatasetBackflow.standardFieldMappings')}
          <small className="block text-foreground-muted">{t('evaluation.traceDatasetBackflow.useInputOutputTraceOrNone')}</small>
          <textarea key={mode + ':' + datasetId + ':' + existingFields.length} className={control} name="mappings" rows={6}
            defaultValue={JSON.stringify((mode === 'new' ? defaultFields : existingFields).map(field => suggestedMapping(field.key)), null, 2)} />
        </label>
        {drafts.map(item => {
          const key = traceCaseSourceKey(item.source);
          return <div key={key} className="space-y-1">
            <label className="block space-y-1 text-sm">{t('evaluation.traceDatasetBackflow.case', { traceId: key })}
              <textarea className={control} rows={5} value={edited[key] ?? '{}'}
                onChange={event => setEdited(previous => ({ ...previous, [key]: event.target.value }))} />
            </label>
            {item.warnings.length > 0 && <ul className="list-inside list-disc text-xs text-foreground-muted">
              {item.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
            </ul>}
          </div>;
        })}
        <Button type="submit" size="sm" disabled={mode === 'existing' && !datasetId}>{busy ? t('evaluation.traceDatasetBackflow.saving') : t('evaluation.traceDatasetBackflow.saveToDataset')}</Button>
      </fieldset>
    </form>}
    {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
    {result && <p role="status" className="text-sm">
      {t('evaluation.traceDatasetBackflow.savedCasesAndSkippedDuplicates', { inserted: result.inserted, skippedDuplicates: result.skippedDuplicates, value3: ' ' })}
      <Link className="text-primary hover:underline" href={'/dataset/' + encodeURIComponent(result.datasetId) + '?' +
        new URLSearchParams({ revision: result.revision })}>{t('evaluation.traceDatasetBackflow.viewDataset')}</Link>
    </p>}
  </>;
  return presentation === 'dialog' ? <div className="space-y-3">{body}</div> :
    <details className="space-y-3 rounded-md border border-border p-3">
      <summary className="cursor-pointer text-sm font-medium">{t('evaluation.traceDatasetBackflow.importTracesIntoADataset', { length: sources.length })}</summary>
      {body}
    </details>;
}

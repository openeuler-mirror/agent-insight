/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { ChevronLeft, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createDatasetBackflowClient, traceCaseSourceKey } from '@/lib/api/modules/evaluation/dataset-backflow';
import type { BackflowDraft, BackflowDraftBatch, BackflowField, BackflowFieldMapping, BackflowResult, BackflowTarget, TraceCaseSource } from '@/lib/api/modules/evaluation/dataset-backflow';
import { createEvaluationClient, type DatasetSummary } from '@/lib/api/modules/evaluation/evaluation';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { cn } from '@/lib/shared/utils';

const api = createDatasetBackflowClient();
const datasets = createEvaluationClient();
const copy = 'evaluation.traceDatasetBackflow.';
const control = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';
const columns = 'grid grid-cols-[minmax(180px,1fr)_110px_minmax(190px,1.2fr)_40px] gap-3 px-3 py-2';
const steps = ['target', 'mapping', 'preview'] as const;
const fieldTypes = ['text', 'number', 'boolean', 'json'] as const;
const sources = ['input', 'output', 'trace', 'none'] as const;

type Step = typeof steps[number];
type Mode = BackflowTarget['mode'];
type Source = BackflowFieldMapping['source'];
type ConfiguredField = BackflowField & { source: Source; existing?: boolean };
type PreviewRow = Omit<BackflowDraft, 'values'> & { label: string; values: Record<string, string | boolean> };

function suggestedSource(key: string): Source {
  switch (key.trim().toLowerCase()) {
    case 'input': return 'input';
    case 'output':
    case 'expected_output':
    case 'expectedoutput':
    case 'reference_output': return 'output';
    case 'trace':
    case 'trajectory': return 'trace';
    default: return 'none';
  }
}

function newFields(t: Translate): ConfiguredField[] {
  return [
    { key: 'input', label: t(copy + 'input'), type: 'text', source: 'input' },
    { key: 'reference_output', label: t(copy + 'referenceOutput'), type: 'text', source: 'output' },
    { key: 'trajectory', label: t(copy + 'trajectory'), type: 'json', source: 'trace' },
  ];
}

function writableRows(items: readonly DatasetSummary[]) {
  return items.filter(item => !item.readOnly && item.datasetKind !== 'benchmark' && item.generationSource !== 'trace')
    .sort((left, right) => {
      const time = (item: DatasetSummary) => Date.parse(item.updatedAt || item.createdAt) || 0;
      return time(right) - time(left);
    });
}

function previewValue(field: ConfiguredField, draft: BackflowDraft): string | boolean {
  const value = field.source === 'none' ? undefined : draft.values[field.source];
  if (field.type === 'boolean') return value === true || value === 'true';
  if (value === undefined || (value === null && field.type !== 'json')) return '';
  return field.type !== 'json' && typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function caseValues(rows: PreviewRow[], fields: ConfiguredField[]) {
  return rows.map((row, position) => {
    const values: Record<string, unknown> = {};
    for (const { key, label, type } of fields) {
      const value = row.values[key];
      if (type === 'number' || type === 'json') {
        if (typeof value !== 'string' || !value.trim()) continue;
        try {
          if (type === 'json') values[key] = JSON.parse(value);
          else {
            const number = Number(value);
            if (!Number.isFinite(number)) throw new Error();
            values[key] = number;
          }
        } catch {
          throw createUiError(copy + (type === 'json' ? 'invalidJsonValue' : 'invalidNumberValue'), undefined, { label, n: position + 1 });
        }
      } else {
        values[key] = value;
      }
    }
    return { source: row.source, values };
  });
}

export function TraceDatasetBackflow({ projectId, sources: requested, labels, initialName, onClose, onSaved }: {
  projectId: string;
  sources: readonly TraceCaseSource[];
  labels?: ReadonlyMap<string, { input: string; output: string }>;
  initialName?: string;
  onClose(): void;
  onSaved(result: BackflowResult): void;
}) {
  const { t } = useI18n();
  const [pinnedSources] = useState(requested);
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController>(undefined);
  const replay = useRef<{ fingerprint: string; key: string }>(undefined);
  const mappedTarget = useRef<string>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<Step>('target');
  const [mode, setMode] = useState<Mode>('new');
  const [name, setName] = useState(() => initialName ?? t(copy + 'defaultName'));
  const [description, setDescription] = useState('');
  const [datasetId, setDatasetId] = useState('');
  const [list, setList] = useState<{ items: DatasetSummary[]; nextCursor?: string }>({ items: [] });
  const [fields, setFields] = useState<ConfiguredField[]>([]);
  const [drafts, setDrafts] = useState<BackflowDraft[]>([]);
  const [failures, setFailures] = useState<BackflowDraftBatch['failures']>([]);
  const [preview, setPreview] = useState<PreviewRow[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [preparing, setPreparing] = useState(true);
  const [busy, setBusy] = useState<'loading' | 'saving'>();
  const [error, setError] = useState('');
  const selected = list.items.find(item => item.id === datasetId);
  const active = preview[activeIndex];
  const saving = busy === 'saving';

  useEffect(() => {
    dialog.current?.showModal();
    return () => operation.current?.abort();
  }, []);

  useEffect(() => {
    const active = new AbortController();
    async function prepare() {
      setPreparing(true);
      setError('');
      try {
        if (pinnedSources.length < 1 || pinnedSources.length > 100) {
          throw createUiError(copy + 'selectToTracesAtATime', 'WEB_DATASET_BACKFLOW_COUNT');
        }
        const [page, batch] = await Promise.all([
          datasets.list(projectId, undefined, active.signal),
          api.traceDrafts(projectId, pinnedSources, active.signal),
        ]);
        if (active.signal.aborted) return;
        const items = writableRows(page.items);
        setList({ items, nextCursor: page.nextCursor });
        setDatasetId(items[0]?.id ?? '');
        setMode(!initialName && items.length ? 'existing' : 'new');
        setDrafts(batch.drafts);
        setFailures(batch.failures);
        if (!batch.drafts.length) setError(t(copy + 'allDraftsFailed'));
      } catch (failure) {
        if (!active.signal.aborted) setError(errorMessage(failure));
      } finally {
        if (!active.signal.aborted) setPreparing(false);
      }
    }
    void prepare();
    return () => active.abort();
  }, [projectId, pinnedSources, attempt, t, initialName]);

  useEffect(() => { dialog.current?.scrollTo({ top: 0 }); }, [step]);

  async function perform(kind: 'loading' | 'saving', run: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return;
    const active = operation.current = new AbortController();
    setBusy(kind);
    setError('');
    try { await run(active.signal); }
    catch (failure) { if (!active.signal.aborted) setError(errorMessage(failure)); }
    finally {
      operation.current = undefined;
      if (!active.signal.aborted) setBusy(undefined);
    }
  }

  function chooseMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setError('');
    mappedTarget.current = undefined;
  }

  function goToMapping() {
    if (mode === 'new' && !name.trim()) {
      setError(t(copy + 'enterTheDatasetName'));
      return;
    }
    if (mode === 'existing' && !selected) {
      setError(t(copy + 'selectAnExistingWritableDataset'));
      return;
    }
    setError('');
    const key = mode === 'new' ? 'new' : selected!.id + ':' + selected!.revision;
    function enter(next?: ConfiguredField[]) {
      if (next) setFields(next);
      mappedTarget.current = key;
      setStep('mapping');
    }
    if (mappedTarget.current === key) enter();
    else if (mode === 'new') enter(newFields(t));
    else if (selected) void perform('loading', async signal => {
      const version = await datasets.get(projectId, selected.id, selected.revision, signal);
      const existing = version.fields.map(field => ({ ...field, existing: true, source: suggestedSource(field.key) }));
      const defaults = newFields(t).filter(field => (field.source !== 'trace' || version.datasetKind === 'trajectory')
        && !existing.some(item => item.source === field.source));
      if (!signal.aborted) enter([...defaults, ...existing]);
    });
  }

  function loadMoreDatasets() {
    if (!list.nextCursor) return;
    void perform('loading', async signal => {
      const page = await datasets.list(projectId, list.nextCursor, signal);
      if (signal.aborted) return;
      setList(current => ({ items: writableRows([...new Map([...current.items, ...page.items].map(item => [item.id, item])).values()]),
        nextCursor: page.nextCursor }));
    });
  }

  function updateField(key: string, patch: Partial<ConfiguredField>) {
    setFields(current => current.map(field => field.key === key ? { ...field, ...patch } : field));
    setError('');
  }

  function addField() {
    const keys = new Set(fields.map(field => field.key));
    const labels = new Set(fields.map(field => field.label.trim().toLowerCase()));
    let index = 1;
    while (keys.has(`custom_field_${index}`) || labels.has(t(copy + 'newFieldName', { n: index }).toLowerCase())) index++;
    setFields(current => [...current, {
      key: `custom_field_${index}`, label: t(copy + 'newFieldName', { n: index }), type: 'text', source: 'none',
    }]);
    setError('');
  }

  function goToPreview() {
    if (!fields.length) { setError(t(copy + 'atLeastOneField')); return; }
    if (fields.some(field => !field.label.trim())) { setError(t(copy + 'missingFieldName')); return; }
    if (new Set(fields.map(field => field.label.trim().toLowerCase())).size !== fields.length) {
      setError(t(copy + 'duplicateFieldName'));
      return;
    }
    if (!fields.some(field => field.source !== 'none')) { setError(t(copy + 'mapAtLeastOneField')); return; }
    setPreview(drafts.map(original => {
      const label = labels?.get(traceCaseSourceKey(original.source));
      const draft = label ? { ...original, values: { ...original.values, ...label } } : original;
      return {
        ...draft,
        label: typeof draft.values.input === 'string' && draft.values.input.trim() ? draft.values.input : traceCaseSourceKey(draft.source),
        values: Object.fromEntries(fields.map(field => [field.key, previewValue(field, draft)])),
      };
    }));
    setActiveIndex(0);
    setError('');
    setStep('preview');
  }

  function changeValue(key: string, value: string | boolean) {
    setPreview(rows => rows.map((row, index) => index === activeIndex ? { ...row, values: { ...row.values, [key]: value } } : row));
  }

  function close() {
    dialog.current?.close();
    onClose();
  }

  function save() {
    if (!preview.length || (mode === 'existing' && !selected)) return;
    void perform('saving', async signal => {
      const configured = fields.filter(field => !field.existing).map(({ key, label, type }) => ({ key, label: label.trim(), type }));
      const target: BackflowTarget = mode === 'new'
        ? { mode, name: name.trim(), description: description.trim(), fields: configured }
        : { mode, datasetId: selected!.id, revision: selected!.revision, newFields: configured };
      const cases = caseValues(preview, fields);
      const mappings = fields.map(({ key, source }) => ({ key, source }));
      const fingerprint = JSON.stringify({ target, cases, mappings });
      if (replay.current?.fingerprint !== fingerprint) replay.current = { fingerprint, key: requestUuid() };
      const saved = await api.save(projectId, target, cases, mappings, replay.current.key, signal);
      if (!signal.aborted) {
        onSaved(saved);
        close();
      }
    });
  }

  return <dialog ref={dialog} onCancel={event => {
    event.preventDefault();
    if (!saving) close();
  }}
    aria-labelledby={titleId} className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-5xl gap-4 overflow-y-auto rounded-lg border border-border bg-card p-6 text-foreground shadow-xl backdrop:bg-black/50 open:grid">
    <header className="pr-8">
      <h2 id={titleId} className="text-lg font-semibold">{t('tracePage.addToDataset')}</h2>
      <p className="mt-1 text-sm text-foreground-muted">{t(copy + 'instructions')}</p>
      <Button className="absolute right-3 top-3 h-8 w-8 p-0 text-lg" size="sm" variant="ghost" disabled={saving}
        aria-label={t('common.close')} type="button" onClick={close}>×</Button>
    </header>
    <div className="grid grid-cols-3 border-b border-border text-xs">
      {steps.map((value, i) => <div key={value} aria-current={step === value ? 'step' : undefined}
        className={cn('border-b-2 border-transparent px-3 py-2 text-center text-foreground-muted', step === value && 'border-primary font-medium text-primary')}>
        {i + 1} {t(copy + 'step.' + value)}
      </div>)}
    </div>
    {preparing && <p role="status" className="py-14 text-center text-sm text-foreground-muted">{t(copy + 'readingTrace')}</p>}
    {!preparing && failures.length > 0 && <div className="rounded-md border border-warning-border bg-warning-subtle p-3 text-sm text-warning">
      <p>{t(copy + 'skippedDrafts', { count: failures.length })}</p>
      <ul className="mt-1 max-h-28 list-inside list-disc overflow-auto break-all text-xs">
        {failures.map(({ source, error }, index) => <li key={traceCaseSourceKey(source) + ':' + index}>
          {traceCaseSourceKey(source)} · {errorMessage(error)}
        </li>)}
      </ul>
    </div>}
    {!preparing && drafts.length > 0 && step === 'target' && <div className="grid gap-5 py-2">
      <div className="grid gap-2">
        <span className="text-xs font-medium text-foreground-muted">{t(copy + 'saveMode')}</span>
        <div className="grid grid-cols-2 overflow-hidden rounded-md border border-border">
          {(['existing', 'new'] as const).map(option => <button type="button" key={option} aria-pressed={mode === option} disabled={!!busy}
            className={cn('min-h-10 px-3 text-sm transition-colors hover:bg-background-secondary', option === 'new' && 'border-l border-border',
              mode === option && 'bg-primary-subtle font-medium text-primary')} onClick={() => chooseMode(option)}>
            {t(copy + (option === 'existing' ? 'appendToAnExistingDataset' : 'createDataset'))}
          </button>)}
        </div>
      </div>
      {mode === 'existing' ? <div className="grid gap-2">
        <label className="grid gap-2 text-xs font-medium text-foreground-muted">{t(copy + 'datasets')}
          <ChoiceSelect label={t(copy + 'datasets')} className="w-full text-foreground" value={datasetId} disabled={!!busy}
            onValueChange={nextValue => { setDatasetId(nextValue); setError(''); }}>
            <option value="">{t(copy + 'selectADataset')}</option>
            {list.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </ChoiceSelect>
        </label>
        {!list.items.length && <p className="text-xs text-foreground-muted">{t(copy + 'noWritableDatasets')}</p>}
        {list.nextCursor && <Button type="button" variant="outline" size="sm" className="w-fit" disabled={!!busy} onClick={loadMoreDatasets}>
          {t(copy + 'loadMoreDatasets')}
        </Button>}
      </div> : <div className="grid gap-4">
        <label className="grid gap-2 text-xs font-medium text-foreground-muted">{t(copy + 'datasetName')}
          <Input maxLength={100} value={name} onChange={event => setName(event.target.value)} />
        </label>
        <label className="grid gap-2 text-xs font-medium text-foreground-muted">{t(copy + 'descriptionOptional')}
          <textarea className={control} rows={3} maxLength={2000} value={description} onChange={event => setDescription(event.target.value)} />
        </label>
      </div>}
    </div>}
    {step === 'mapping' && <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span className="font-medium">{mode === 'existing' ? selected?.name : name}</span>
        <span className="text-foreground-muted">{t(copy + 'fieldsAndTraces', { fields: fields.length, traces: drafts.length })}</span>
      </div>
      <div className="overflow-x-auto border-y border-border">
        <div className="min-w-[620px]">
          <div className={columns + ' bg-background-secondary text-xs font-medium text-foreground-muted'}>
            <span>{t(copy + 'fieldName')}</span><span>{t(copy + 'fieldType')}</span><span>{t(copy + 'source')}</span>
          </div>
          {fields.map((field, i) => <div key={field.key} className={cn(columns, 'items-center', i > 0 && 'border-t border-border')}>
            {field.existing ? <span className="truncate text-sm">{field.label}</span> :
              <Input aria-label={t(copy + 'fieldName')} value={field.label} maxLength={80}
                onChange={event => updateField(field.key, { label: event.target.value })} />}
            {field.existing ? <span className="text-xs text-foreground-muted">{t(copy + 'type.' + field.type)}</span> :
              <ChoiceSelect className="w-full" label={t(copy + 'typeForField', { label: field.label })} value={field.type}
                onValueChange={nextValue => updateField(field.key, { type: nextValue as BackflowField['type'] })}>
                {fieldTypes.map(type => <option key={type} value={type}>{t(copy + 'type.' + type)}</option>)}
              </ChoiceSelect>}
            <ChoiceSelect className="w-full" label={field.label + ' ' + t(copy + 'source')} value={field.source}
              onValueChange={nextValue => updateField(field.key, { source: nextValue as Source })}>
              {sources.map(source => <option key={source} value={source}>{source}</option>)}
            </ChoiceSelect>
            {!field.existing && <Button type="button" variant="ghost" size="icon" className="size-8 text-foreground-muted hover:text-error"
              aria-label={t(copy + 'removeField', { label: field.label })} onClick={() => {
                setFields(current => current.filter(item => item.key !== field.key)); setError('');
              }}><Trash2 className="size-4" aria-hidden /></Button>}
          </div>)}
        </div>
      </div>
      <Button type="button" variant="outline" size="sm" className="w-fit gap-1.5" disabled={fields.length >= 50} onClick={addField}>
        <Plus className="size-4" aria-hidden />{t(copy + 'addField')}
      </Button>
    </div>}
    {step === 'preview' && active && <fieldset disabled={saving} className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3 text-sm">
        <span className="font-medium">{t(copy + (mode === 'existing' ? 'appendPreview' : 'createPreview'), { name: mode === 'existing' ? selected?.name ?? '' : name })}</span>
        <span className="text-foreground-muted">{t(copy + (mode === 'existing' ? 'previewWithNewFields' : 'previewWithFields'), {
          count: preview.length, fields: mode === 'existing' ? fields.filter(field => !field.existing).length : fields.length,
        })}</span>
      </div>
      <div className={cn('grid min-w-0 gap-4', preview.length > 1 && 'md:grid-cols-[220px_minmax(0,1fr)]')}>
        {preview.length > 1 && <div className="grid max-h-[56vh] content-start gap-1 overflow-y-auto border-border md:border-r md:pr-3">
          {preview.map((row, i) => <button type="button" key={traceCaseSourceKey(row.source)} aria-pressed={activeIndex === i}
            className={cn('w-full rounded-sm px-2 py-2 text-left text-xs hover:bg-background-secondary',
              activeIndex === i && 'bg-primary-subtle text-primary')} onClick={() => { setActiveIndex(i); setError(''); }}>
            <span className="block font-medium">{t(copy + 'previewCase', { n: i + 1 })}</span>
            <span className="mt-0.5 block truncate text-foreground-muted">{row.label}</span>
          </button>)}
        </div>}
        <div className="grid min-w-0 gap-4">
          {fields.map(field => <label key={field.key} className="grid gap-2 text-xs font-medium text-foreground-muted">
            {field.label} · {field.key}
            {field.type === 'boolean' ? <input type="checkbox" className="size-4 accent-primary" checked={active.values[field.key] === true}
              onChange={event => changeValue(field.key, event.target.checked)} /> :
              field.type === 'number' ? <Input inputMode="decimal" value={String(active.values[field.key] ?? '')}
                onChange={event => changeValue(field.key, event.target.value)} /> :
                <textarea className={cn(control, 'field-sizing-fixed resize-y overflow-y-auto',
                  field.type === 'json' ? 'h-64 font-mono text-xs' : 'h-28')}
                  rows={field.type === 'json' ? 7 : 4} spellCheck={field.type !== 'json'} value={String(active.values[field.key] ?? '')}
                  onChange={event => changeValue(field.key, event.target.value)} />}
          </label>)}
          {active.warnings.length > 0 && <p className="rounded-md border border-warning-border bg-warning-subtle p-3 text-sm text-warning">
            {active.warnings.join(' ')}
          </p>}
        </div>
      </div>
    </fieldset>}
    {error && <p role="alert" className="break-words rounded-md border border-error-border bg-error-subtle p-3 text-sm text-error">{error}</p>}
    <footer className="flex flex-wrap items-center justify-between gap-2">
      <div>{step !== 'target' && <Button type="button" variant="ghost" disabled={saving} className="gap-1" onClick={() => {
        setStep(step === 'preview' ? 'mapping' : 'target'); setError('');
      }}><ChevronLeft className="size-4" aria-hidden />{t(copy + 'previousStep')}</Button>}</div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" type="button" disabled={saving} onClick={close}>{t('common.cancel')}</Button>
        {!preparing && drafts.length === 0 && <Button type="button" onClick={() => setAttempt(i => i + 1)}>{t(copy + 'retryPreparation')}</Button>}
        {step === 'target' && <Button type="button" disabled={preparing || !!busy || !drafts.length} onClick={goToMapping}>{t(copy + 'nextMapping')}</Button>}
        {step === 'mapping' && <Button type="button" onClick={goToPreview}>{t(copy + 'nextPreview')}</Button>}
        {step === 'preview' && <Button type="button" disabled={saving || !preview.length} onClick={save}>
          {saving ? t(copy + 'saving') : t(copy + 'confirmAdd', { count: preview.length })}
        </Button>}
      </div>
    </footer>
  </dialog>;
}

export function TraceBackflowNotice({ result, onDismiss }: { result: BackflowResult; onDismiss(): void }) {
  const { t } = useI18n();
  return <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-3 py-2 text-sm">
    <span>{t(copy + 'savedCasesAndSkippedDuplicates', { inserted: result.inserted, skippedDuplicates: result.skippedDuplicates, value3: '' })}</span>
    <Link className="text-primary hover:underline" href={'/dataset/' + encodeURIComponent(result.datasetId) + '?' +
      new URLSearchParams({ revision: result.revision })}>{t(copy + 'viewDataset')}</Link>
    <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onDismiss}>{t('common.close')}</Button>
  </div>;
}

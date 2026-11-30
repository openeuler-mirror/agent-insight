'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { DeleteDataset } from './DatasetGeneration';
import { useRouter } from 'next/navigation';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { benchmarkColumnText, createBenchmarkClient } from '@/lib/api/benchmark';
import type { FaultMode } from '@/lib/api/benchmark';
import { createEvaluationClient } from '@/lib/api/evaluation';
import type { DatasetDraft, DatasetSummary, DatasetVersion } from '@/lib/api/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationClient();
const textControl = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';
const kindName = (t: Translate) => ({ ideal_output: t('evaluation.datasetWorkspace.expectedOutput'), trajectory: t('evaluation.datasetWorkspace.trajectory'), reliability: t('evaluation.datasetWorkspace.reliability'), benchmark: 'Benchmark' });
const benchmarkApi = createBenchmarkClient();
const faultErrors: Record<string, string> = {
  DATASET_FAULT_MODE_REQUIRED: 'evaluation.datasetWorkspace.faultModeRequired',
  DATASET_FAULT_MODE_UNKNOWN: 'evaluation.datasetWorkspace.faultModeUnknown',
  DATASET_FAULT_SUBMODE_INVALID: 'evaluation.datasetWorkspace.faultSubmodeInvalid',
  DATASET_FAULT_PARAMETER_INVALID: 'evaluation.datasetWorkspace.faultParameterInvalid',
  DATASET_FAULT_REGISTRY_UNAVAILABLE: 'evaluation.datasetWorkspace.faultRegistryUnavailable',
};

function datasetFormError(t: Translate, error: unknown) {
  if (error instanceof ApiRequestError && Object.hasOwn(faultErrors, error.details.code)) {
    return t('web.errors.request.details', {
      message: t(faultErrors[error.details.code]), code: error.details.code,
      errorId: error.details.error_id, requestId: error.details.request_id,
    });
  }
  return errorMessage(error);
}

function readArray(t: Translate, raw: FormDataEntryValue | null, label: string): unknown[] {
  let result: unknown;
  try { result = JSON.parse(String(raw || '[]')) as unknown; } catch {
    throw new Error(t('evaluation.datasetWorkspace.requiresAValidJsonArray', { label: label }) + ' · WEB_DATASET_INVALID_JSON');
  }
  if (!Array.isArray(result)) throw new Error(t('evaluation.datasetWorkspace.requiresAValidJsonArray', { label: label }) + ' · WEB_DATASET_INVALID_JSON');
  return result;
}

function DatasetForm({ projectId, existing, onSaved, onCancel }: {
  projectId: string;
  existing?: DatasetVersion;
  onSaved: (saved: DatasetVersion) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<DatasetDraft['datasetKind']>(existing?.datasetKind === 'benchmark'
    ? 'ideal_output' : existing?.datasetKind ?? 'ideal_output');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const request = useRef<{ content: string; key: string } | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    setError(undefined);
    const data = new FormData(event.currentTarget);
    let draft: DatasetDraft;
    try {
      draft = {
        name: String(data.get('name')),
        description: String(data.get('description')),
        targetAgent: String(data.get('targetAgent')),
        targetSkill: String(data.get('targetSkill')),
        tags: String(data.get('tags')).split(',').map(tag => tag.trim()).filter(Boolean),
        datasetKind: kind,
        fields: readArray(t, data.get('fields'), t('evaluation.datasetWorkspace.customFields')),
        cases: readArray(t, data.get('cases'), t('evaluation.datasetWorkspace.caseList')),
      };
    } catch (failure) {
      setError(failure);
      return;
    }
    const content = JSON.stringify(draft);
    if (request.current?.content !== content) request.current = { content, key: crypto.randomUUID() };
    const { key } = request.current;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    try {
      const saved = existing
        ? await api.replace(projectId, existing.id, existing.revision, draft, key, controller.signal)
        : await api.create(projectId, draft, key, controller.signal);
      if (!controller.signal.aborted) onSaved(saved);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <form className="max-w-3xl space-y-4 rounded-lg border border-border bg-background p-5" onSubmit={submit}>
      <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.name')}<Input name="name" defaultValue={existing?.name} required maxLength={100} /></label>
      <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.type')}
        <select className={textControl} name="kind" value={kind} onChange={event => {
          const value = event.target.value;
          setKind(value === 'trajectory' || value === 'reliability' ? value : 'ideal_output');
        }}>
          <option value="ideal_output">{t('evaluation.datasetWorkspace.expectedOutput')}</option>
          <option value="trajectory">{t('evaluation.datasetWorkspace.trajectory')}</option>
          <option value="reliability">{t('evaluation.datasetWorkspace.reliability')}</option>
        </select>
      </label>
      <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.description')}
        <textarea className={textControl} name="description" defaultValue={existing?.description} maxLength={2000} rows={2} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.targetAgent')}<Input name="targetAgent" defaultValue={existing?.targetAgent} maxLength={128} /></label>
        <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.targetSkill')}<Input name="targetSkill" defaultValue={existing?.targetSkill} maxLength={128} /></label>
      </div>
      <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.tagsCommaSeparated')}<Input name="tags" defaultValue={existing?.tags.join(', ')} /></label>
      <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.customFieldsJson')}
        <textarea className={textControl + ' font-mono'} name="fields" defaultValue={JSON.stringify(existing?.fields ?? [], null, 2)} rows={3} />
      </label>
      <label className="block space-y-1 text-sm">{t('evaluation.datasetWorkspace.casesJson')}
        <textarea className={textControl + ' font-mono'} name="cases" defaultValue={JSON.stringify(existing?.cases ?? [], null, 2)} rows={7} />
        <small className="block text-foreground-muted">{t('evaluation.datasetWorkspace.includeInputForEachCaseYou')}</small>
      </label>
      {kind === 'reliability' && <FaultModes projectId={projectId} />}
      {error !== undefined && <p role="alert" className="break-words text-sm text-error">{datasetFormError(t, error)}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{saving ? t('evaluation.datasetWorkspace.saving') : t('evaluation.datasetWorkspace.saveDataset')}</Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

function FaultModes({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState('');
  const [filter, setFilter] = useState('');
  const [catalog, setCatalog] = useState<{ items: FaultMode[]; registryVersion: string }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const active = new AbortController();
    setCatalog(undefined);
    setError('');
    benchmarkApi.faultModes(projectId, filter || undefined, active.signal).then(value => {
      if (!active.signal.aborted) setCatalog(value);
    }).catch(failure => { if (!active.signal.aborted) setError(errorMessage(failure)); });
    return () => active.abort();
  }, [projectId, filter, open]);
  return <details className="rounded-md border border-border p-3" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium">{t('evaluation.datasetWorkspace.viewFaultModesAndParameters')}</summary>
    <p className="my-2 text-xs text-foreground-muted">{t('evaluation.datasetWorkspace.setFaultInjectionTypeInThe')}</p>
    <div className="flex items-end gap-2">
      <label className="space-y-1 text-sm">{t('evaluation.datasetWorkspace.filterByPlatform')}<Input value={platform} onChange={event => setPlatform(event.target.value)} /></label>
      <Button type="button" size="sm" variant="outline" onClick={() => setFilter(platform.trim())}>{t('evaluation.datasetWorkspace.filters')}</Button>
    </div>
    {error && <p role="alert" className="mt-2 break-words text-sm text-error">{error}</p>}
    {!catalog && !error && <p role="status" className="mt-2 text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.loadingFaultModes')}</p>}
    {catalog && <p className="mt-2 text-xs text-foreground-muted">{t('evaluation.datasetWorkspace.registryModes', { registryVersion: catalog.registryVersion, length: catalog.items.length })}</p>}
    <ul className="mt-2 divide-y divide-border text-sm">{catalog?.items.map(item => <li key={item.id} className="space-y-1 py-2">
      <p className="font-medium">{locale === 'en' ? item.nameEn ?? item.name : item.name} · <code>{item.id}</code></p>
      <p>{item.description}</p>
      {item.supportedPlatforms.length > 0 && <p>{t('evaluation.datasetWorkspace.supportedPlatforms', { value1: item.supportedPlatforms.join(t('evaluation.shared.listSeparator')) })}</p>}
      {item.submodes.map(mode => <p key={mode.id}>{mode.name} · <code>{mode.id}</code> · {mode.description}</p>)}
      {item.parameters.map(parameter => <p key={parameter.key}>{parameter.label} · <code>{parameter.key}</code> · {parameter.type}{parameter.required ? t('evaluation.datasetWorkspace.required') : ''}{parameter.unit ? ' · ' + parameter.unit : ''}</p>)}
    </li>)}</ul>
  </details>;
}

function BenchmarkCases({ dataset }: { dataset: DatasetVersion }) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const benchmark = dataset.benchmark;
  const presentation = benchmark?.presentation;
  const caseTable = presentation?.caseTable;
  const columns = caseTable?.columns.length ? caseTable.columns : [
    { path: 'externalCaseId', label: t('evaluation.datasetWorkspace.caseId'), type: 'text' as const, truncate: undefined },
    { path: 'input', label: t('evaluation.datasetWorkspace.input'), type: 'text' as const, truncate: undefined },
  ];
  const searchPaths = caseTable?.searchPaths.length ? caseTable.searchPaths : ['externalCaseId', 'input'];
  const needle = query.trim().toLowerCase();
  const cases = dataset.cases.filter(item => !needle ||
    searchPaths.some(path => benchmarkColumnText(item, path).toLowerCase().includes(needle)));
  return <section className="space-y-3">
    {benchmark && <dl className="grid gap-2 rounded-lg border border-border p-3 text-sm sm:grid-cols-3">
      <div><dt className="font-medium">{t('evaluation.datasetWorkspace.dataSource')}</dt><dd>{benchmark.displayName} · {benchmark.adapterKey}</dd></div>
      <div><dt className="font-medium">{t('evaluation.datasetWorkspace.evaluators')}</dt><dd>{presentation?.evaluator?.displayName ?? benchmark.evaluatorKey}</dd></div>
      <div><dt className="font-medium">{t('evaluation.datasetWorkspace.status')}</dt><dd>{benchmark.status}{benchmark.profileKey ? ' · ' + benchmark.profileKey : ''}</dd></div>
    </dl>}
    {presentation?.evaluator?.description && <p className="text-sm text-foreground-muted">{presentation.evaluator.description}</p>}
    {presentation?.referencePanel && <details className="text-sm">
      <summary className="cursor-pointer">{presentation.referencePanel.title}</summary><p>{presentation.referencePanel.description}</p>
    </details>}
    <Input aria-label={t('evaluation.datasetWorkspace.filterCases')} placeholder={caseTable?.searchPlaceholder ?? t('evaluation.datasetWorkspace.filterCases')} value={query} onChange={event => setQuery(event.target.value)} />
    {cases.length ? <div className="overflow-auto rounded-lg border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-background-secondary text-foreground-muted"><tr>
          {columns.map(column => <th key={column.path} className="p-3">{column.label}</th>)}
        </tr></thead>
        <tbody>{cases.map(item => <tr key={item.id} className="border-t border-border">
          {columns.map(column => {
            const value = benchmarkColumnText(item, column.path);
            return <td key={column.path} className={'p-3 break-words whitespace-pre-wrap' + (column.type === 'code' ? ' font-mono' : '')}>
              {column.truncate && value.length > column.truncate ? value.slice(0, column.truncate) + '…' : value || (column.path === 'externalCaseId' ? item.id : '—')}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div> : <p className="text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.noMatchingCases')}</p>}
  </section>;
}

function DatasetJsonlImport({ projectId, onSaved }: { projectId: string; onSaved: (dataset: DatasetVersion) => void }) {
  const { t } = useI18n();
  const [file, setFile] = useState<File>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController>(undefined);
  const key = useRef<string>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  async function upload() {
    if (!file || pending.current) return;
    if (!file.size) { setError(t('evaluation.datasetWorkspace.selectANonEmptyJsonlFile') + ' · WEB_DATASET_JSONL_EMPTY'); return; }
    const active = new AbortController();
    pending.current = active;
    key.current ??= crypto.randomUUID();
    setLoading(true);
    setError('');
    try {
      const dataset = await api.importDataset(projectId, file, key.current, active.signal);
      if (!active.signal.aborted) {
        if (!dataset.id) throw new Error(t('evaluation.datasetWorkspace.couldNotReadTheImportedDataset') + ' · WEB_API_RESPONSE_ERROR');
        onSaved(dataset);
      }
    } catch (failure) { if (!active.signal.aborted) setError(errorMessage(failure)); }
    finally {
      pending.current = undefined;
      if (!active.signal.aborted) setLoading(false);
    }
  }

  return <details className="mb-4 max-w-3xl rounded-lg border border-border p-4 text-sm">
    <summary className="cursor-pointer font-medium">{t('evaluation.datasetWorkspace.importMultiTurnDatasetJsonl')}</summary>
    <p className="my-2 text-xs text-foreground-muted">{t('evaluation.datasetWorkspace.theFirstLineSpecifiesTheDataset')}</p>
    <label className="space-y-1">{t('evaluation.datasetWorkspace.selectFile')}<Input type="file" accept=".jsonl,.ndjson,application/x-ndjson"
      disabled={loading} onChange={event => { setFile(event.target.files?.[0]); key.current = undefined; setError(''); }} /></label>
    <Button type="button" size="sm" className="mt-2" disabled={loading || !file} onClick={() => void upload()}>
      {loading ? t('evaluation.datasetWorkspace.importing') : t('evaluation.datasetWorkspace.importDataset')}
    </Button>
    {error && <p role="alert" className="mt-2 break-words text-error">{error}</p>}
  </details>;
}

function DatasetList({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [items, setItems] = useState<DatasetSummary[]>([]);
  const [next, setNext] = useState<string>();
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const active = new AbortController();
    setLoading(true);
    setError('');
    api.list(projectId, cursor, active.signal).then(page => {
      if (!active.signal.aborted) { setItems(page.items); setNext(page.nextCursor); }
    }).catch(failure => {
      if (!active.signal.aborted) setError(errorMessage(failure));
    }).finally(() => {
      if (!active.signal.aborted) setLoading(false);
    });
    return () => active.abort();
  }, [projectId, cursor, refresh]);

  return (
    <>
      <PageHeader title={t('evaluation.datasetWorkspace.datasets')} description={t('evaluation.datasetWorkspace.manageReusableCasesAndReferenceOutputs')} actions={<>
        <Button variant="outline" asChild><Link href="/dataset/generate">{t('evaluation.datasetWorkspace.generateFromTraces')}</Link></Button>
        <Button asChild><Link href="/dataset/new">{t('evaluation.datasetWorkspace.createDataset')}</Link></Button>
      </>} />
      {error && <p role="alert" className="mb-3 break-words text-sm text-error">{error}</p>}
      {loading && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.loadingDatasets')}</p>}
      {!loading && !error && !items.length && <p className="rounded-lg border border-border p-6 text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.noDatasetsYet')}</p>}
      {items.length > 0 &&
        <div className="overflow-auto rounded-lg border border-border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-background-secondary text-foreground-muted"><tr><th className="p-3">{t('evaluation.datasetWorkspace.name')}</th><th className="p-3">{t('evaluation.datasetWorkspace.type')}</th><th className="p-3">{t('common.version')}</th><th className="p-3">{t('evaluation.datasetWorkspace.caseList')}</th></tr></thead>
            <tbody>
              {items.map(item => <tr key={item.id} className="border-t border-border">
                <td className="p-3"><Link className="font-medium text-primary hover:underline" href={item.generationStatus === 'generating' || item.generationStatus === 'failed'
                    ? '/dataset/generate?' + new URLSearchParams({ datasetId: item.id }) : `/dataset/${encodeURIComponent(item.id)}`}>
                    {item.name}{item.generationStatus === 'generating' ? t('evaluation.datasetWorkspace.generating') : item.generationStatus === 'failed' ? t('evaluation.datasetWorkspace.generationFailed') : ''}</Link></td>
                <td className="p-3">{kindName(t)[item.datasetKind]}</td><td className="p-3">{item.revision}</td><td className="p-3">{item.caseCount}</td>
              </tr>)}
            </tbody>
          </table>
        </div>}
      <div className="mt-4 flex gap-2">
        <Button variant="outline" size="sm" disabled={loading} onClick={() => setRefresh(value => value + 1)}>{t('evaluation.datasetWorkspace.refresh')}</Button>
        {cursor && <Button variant="outline" size="sm" disabled={loading} onClick={() => setCursor(undefined)}>{t('evaluation.datasetWorkspace.firstPage')}</Button>}
        {next && <Button variant="outline" size="sm" disabled={loading || !!error} onClick={() => setCursor(next)}>{t('evaluation.datasetWorkspace.nextPage')}</Button>}
      </div>
    </>
  );
}

function DatasetDetail({ projectId, id, revision }: { projectId: string; id: string; revision?: string }) {
  const { t } = useI18n();
  const [dataset, setDataset] = useState<DatasetVersion>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const active = new AbortController();
    api.get(projectId, id, revision, active.signal).then(saved => {
      if (!active.signal.aborted) setDataset(saved);
    }).catch(failure => {
      if (!active.signal.aborted) setError(errorMessage(failure));
    });
    return () => active.abort();
  }, [projectId, id, revision]);

  if (error) return <p role="alert" className="break-words text-sm text-error">{error}</p>;
  if (!dataset) return <p role="status" className="text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.loadingDatasets')}</p>;
  const readOnly = dataset.datasetKind === 'benchmark' || dataset.readOnly;
  if (editing && !readOnly) return (
    <>
      <PageHeader title={t('evaluation.datasetWorkspace.edit', { name: dataset.name })} description={t('evaluation.datasetWorkspace.editVersionAndSaveAsA', { revision: dataset.revision })} />
      <DatasetForm projectId={projectId} existing={dataset} onCancel={() => setEditing(false)} onSaved={saved => { setDataset(saved); setEditing(false); }} />
    </>
  );

  const itemUrl = `/dataset/${encodeURIComponent(id)}`;
  const prior = BigInt(dataset.revision) - 1n;
  return (
    <>
      <Link className="mb-4 w-fit text-sm text-primary hover:underline" href="/dataset">{t('evaluation.datasetWorkspace.backToDatasets')}</Link>
      <PageHeader title={dataset.name} description={dataset.description} actions={<>
        {dataset.generationSource === 'trace' && <Button variant="outline" asChild>
          <Link href={'/dataset/generate?' + new URLSearchParams({ datasetId: id })}>{t('evaluation.datasetWorkspace.generationHistory')}</Link>
        </Button>}
        {dataset.datasetKind === 'benchmark' && <Button asChild>
          <Link href={'/experiments/new?' + new URLSearchParams({ datasetId: dataset.id, revision: dataset.revision })}>{t('evaluation.datasetWorkspace.createBenchmarkExperiment')}</Link>
        </Button>}
        {!revision && !readOnly && <Button onClick={() => setEditing(true)}>{t('common.edit')}</Button>}
      </>} />
      {!revision && !readOnly && <DeleteDataset projectId={projectId} id={id} name={dataset.name} />}
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-foreground-muted">
        <span>{kindName(t)[dataset.datasetKind]}</span><span>{t('evaluation.datasetWorkspace.version', { revision: dataset.revision })}</span><span>{t('evaluation.datasetWorkspace.cases', { caseCount: dataset.caseCount })}</span>
        {dataset.targetAgent && <span>{t('evaluation.datasetWorkspace.targetAgent2', { targetAgent: dataset.targetAgent })}</span>}
        {dataset.targetSkill && <span>{t('evaluation.datasetWorkspace.targetSkill2', { targetSkill: dataset.targetSkill })}</span>}
        {prior > 0n && <Link className="text-primary hover:underline" href={`${itemUrl}?revision=${prior}`}>{t('evaluation.datasetWorkspace.viewPreviousVersion')}</Link>}
        {revision && <Link className="text-primary hover:underline" href={itemUrl}>{t('evaluation.datasetWorkspace.returnToLatestVersion')}</Link>}
      </div>
      {dataset.datasetKind === 'benchmark' ? <BenchmarkCases dataset={dataset} /> : dataset.cases.length ? <ul className="divide-y divide-border rounded-lg border border-border">
        {dataset.cases.map(item => <li key={item.id} className="p-4">
          <details>
            <summary className="cursor-pointer break-words text-sm font-medium">{item.id} · {item.input.slice(0, 120)}</summary>
            <dl className="mt-3 grid gap-3 break-words whitespace-pre-wrap text-sm">
              <div><dt className="font-medium">{t('evaluation.datasetWorkspace.input')}</dt><dd>{item.input}</dd></div>
              {item.expectedOutput && <div><dt className="font-medium">{t('evaluation.datasetWorkspace.referenceOutput')}</dt><dd>{item.expectedOutput}</dd></div>}
              {item.trajectory && <div><dt className="font-medium">{t('evaluation.datasetWorkspace.referenceTrajectory')}</dt><dd>{item.trajectory}</dd></div>}
              {dataset.datasetKind === 'reliability' && typeof item.values.fault_injection_type === 'string' && <div>
                <dt className="font-medium">{t('evaluation.datasetWorkspace.faultMode')}</dt><dd>{item.values.fault_injection_type}
                  {typeof item.values.submode === 'string' ? ' · ' + item.values.submode : ''}</dd>
              </div>}
              {item.evaluationFocus && <div><dt className="font-medium">{t('evaluation.datasetWorkspace.evaluationFocus')}</dt><dd>{item.evaluationFocus}</dd></div>}
              {dataset.fields.map(field => Object.hasOwn(item.values, field.key) &&
                <div key={field.key}><dt className="font-medium">{field.label}</dt><dd>{JSON.stringify(item.values[field.key], null, 2)}</dd></div>)}
            </dl>
          </details>
        </li>)}
      </ul> : <p className="rounded-lg border border-border p-6 text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.thisVersionHasNoCases')}</p>}
    </>
  );
}

export function DatasetWorkspace({ projectId, mode = 'list', id, revision }: {
  projectId: string;
  mode?: 'list' | 'create' | 'detail';
  id?: string;
  revision?: string;
}) {
  const { t } = useI18n();
  const router = useRouter();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/dataset" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          {mode === 'list' && <DatasetList projectId={projectId} />}
          {mode === 'create' && <>
            <PageHeader title={t('evaluation.datasetWorkspace.createDataset')} />
            <DatasetJsonlImport projectId={projectId} onSaved={saved => router.push(`/dataset/${encodeURIComponent(saved.id)}`)} />
            <DatasetForm projectId={projectId} onCancel={() => router.push('/dataset')}
              onSaved={saved => router.push(`/dataset/${encodeURIComponent(saved.id)}`)} />
          </>}
          {mode === 'detail' && id && <DatasetDetail key={`${id}@${revision ?? 'latest'}`} projectId={projectId} id={id} revision={revision} />}
        </PageContainer>
      </main>
    </div>
  );
}

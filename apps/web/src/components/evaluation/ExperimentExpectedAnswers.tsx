'use client';

import Link from 'next/link';
import { Pencil, Save } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type DatasetDraft, type DatasetSummary, type DatasetVersion, type ExperimentEvidence } from '@/lib/api/evaluation';
import { createObservationClient, errorMessage } from '@/lib/api/observation';
import { experimentTraceInput, experimentTraceOutput, hasEvaluationCatalog } from '@/lib/experiment-reference-import';
import { ExperimentReferenceImport } from './ExperimentReferenceImport';

const datasetsApi = createEvaluationClient();
const tracesApi = createObservationClient();
const key = 'evaluation.experimentAnswers.';
const missing = '—';
const chip = 'whitespace-nowrap rounded border px-2 py-0.5 text-[11px]';
const caseStatus = (ready: boolean) => chip + (ready
  ? ' border-success-border bg-success-subtle text-success'
  : ' border-border bg-background-secondary text-foreground-muted');

type ReferenceCase = Pick<DatasetVersion['cases'][number], 'id' | 'input' | 'expectedOutput'> & {
  values?: Record<string, unknown>;
};
type TraceSelection = Pick<ExperimentEvidence, 'caseId' | 'traceId' | 'revision' | 'spanId'>;
type Preview = { input: string; output?: string };
type PreparedCase = ReferenceCase & { evidence: ExperimentEvidence; input: string; answer: string; catalog: boolean };

function useTracePreviews(projectId: string, mappings: ReadonlyMap<string, ExperimentEvidence>) {
  const selectionKey = JSON.stringify([...mappings.values()].map(({ caseId, traceId, revision, spanId }) => ({
    caseId, traceId, revision, spanId,
  })));
  const [latest, setLatest] = useState<{ key: string; previews: Map<string, Preview | null> }>();
  useEffect(() => {
    const request = new AbortController();
    const selections = JSON.parse(selectionKey) as TraceSelection[];
    const groups = new Map<string, TraceSelection[]>();
    for (const selection of selections) {
      const group = groups.get(selection.traceId);
      if (group) group.push(selection);
      else groups.set(selection.traceId, [selection]);
    }
    const entries = [...groups.entries()];
    const previews = new Map<string, Preview | null>();
    const stateKey = projectId + selectionKey;
    async function load() {
      for (let start = 0; start < entries.length && !request.signal.aborted; start += 6) {
        await Promise.all(entries.slice(start, start + 6).map(async ([traceId, cases]) => {
          try {
            const detail = await tracesApi.detail(projectId, traceId, request.signal);
            for (const selection of cases) {
              const input = experimentTraceInput(detail, selection);
              previews.set(selection.caseId, input === undefined ? null : {
                input, output: experimentTraceOutput(detail, selection),
              });
            }
          } catch {
            for (const selection of cases) previews.set(selection.caseId, null);
          }
        }));
        if (!request.signal.aborted) setLatest({ key: stateKey, previews: new Map(previews) });
      }
    }
    void load();
    return () => request.abort();
  }, [projectId, selectionKey]);
  return latest?.key === projectId + selectionKey ? latest.previews : undefined;
}

function DatasetCaseRules({ values }: { values?: Record<string, unknown> }) {
  const { t } = useI18n();
  if (!Array.isArray(values?.turns) || !values.turns.length) return null;
  return <details className="mt-1 text-xs text-foreground-muted">
    <summary className="cursor-pointer">{t(key + 'conversationRules', { count: values.turns.length })}</summary>
    <ol className="mt-1 space-y-2">
      {values.turns.map((raw, index) => {
        if (!raw || typeof raw !== 'object') return null;
        const { input, expectedOutput, expectation } = raw as Record<string, unknown>;
        return <li key={index} className="space-y-1 break-words rounded border border-border p-2">
          <p className="whitespace-pre-wrap">{typeof input === 'string' ? input : missing}</p>
          <p className="whitespace-pre-wrap">{typeof expectedOutput === 'string' ? expectedOutput || missing : missing}</p>
          {expectation && typeof expectation === 'object' ? <pre className="whitespace-pre-wrap">{JSON.stringify(expectation, null, 2)}</pre> : null}
        </li>;
      })}
    </ol>
  </details>;
}

export function DatasetExpectedAnswers({ cases, dataset, comparison = false }: {
  cases: readonly ReferenceCase[];
  dataset?: DatasetVersion;
  comparison?: boolean;
}) {
  const { t } = useI18n();
  const covered = cases.filter(item => item.expectedOutput.trim()).length;
  const reliability = dataset?.datasetKind === 'reliability';
  return <section className="space-y-3">
    <h2 className="text-sm font-bold">{t(key + 'checkDatasetAnswers')}</h2>
    <p className="text-xs text-foreground-secondary">{t(key + (comparison ? 'comparisonDatasetReference' :
      reliability ? 'reliabilityBeforeExecution' : 'beforeExecution'))}</p>
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background-secondary px-3 py-2.5 text-xs">
      <b>{t(key + 'datasetCoverage', { covered, total: cases.length })}</b>
      <span className="text-foreground-muted">{t(key + (covered === cases.length ? 'coverageComplete' : 'coverageIncomplete'))}</span>
    </div>
    <div className="max-h-[420px] overflow-auto rounded-lg border border-border">
      <table className="w-full min-w-[560px] text-left text-xs">
        <thead className="sticky top-0 bg-background-secondary"><tr>
          <th scope="col" className="p-2.5">{t(key + 'taskInput')}</th>
          {reliability && <th scope="col" className="p-2.5">{t(key + 'faultType')}</th>}
          <th scope="col" className="p-2.5">{t('evaluation.experimentWizard.expectedAnswers')}</th>
          <th scope="col" className="p-2.5">{t(key + 'status')}</th>
        </tr></thead>
        <tbody>{cases.map(item => <tr className="border-t border-border align-top" key={item.id}>
          <td className="max-w-[320px] whitespace-pre-wrap break-words p-2.5">{item.input || missing}<DatasetCaseRules values={item.values} /></td>
          {reliability && <td className="p-2.5">{typeof item.values?.fault_injection_type === 'string' ? item.values.fault_injection_type : missing}</td>}
          <td className="max-w-[360px] whitespace-pre-wrap break-words p-2.5">{item.expectedOutput || missing}</td>
          <td className="p-2.5"><span className={caseStatus(Boolean(item.expectedOutput.trim()))}>
            {t(key + (item.expectedOutput.trim() ? 'datasetProvided' : 'notAnnotated'))}
          </span></td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="text-[11px] text-foreground-muted">{t(key + 'readOnlySnapshot')}</p>
  </section>;
}

function catalogFields(values?: Record<string, unknown>) {
  return {
    ...(values?.available_tools !== undefined && { available_tools: values.available_tools }),
    ...(values?.available_skills !== undefined && { available_skills: values.available_skills }),
  };
}

function SaveReferenceDataset({ projectId, name, agentName, cases }: {
  projectId: string;
  name: string;
  agentName: string;
  cases: readonly PreparedCase[];
}) {
  const { t } = useI18n();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController>(undefined);
  const operation = useRef<{ digest: string; id: string }>(undefined);
  const [datasetName, setDatasetName] = useState('');
  const [saved, setSaved] = useState<DatasetSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fallback = t(key + 'defaultDatasetName', { name: name.trim() || t(key + 'experimentNameFallback') }).slice(0, 50);
  useEffect(() => () => pending.current?.abort(), []);

  async function save() {
    if (pending.current || !cases.length) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError('');
    try {
      const versions = new Map<string, Promise<DatasetVersion>>();
      const rows = await Promise.all(cases.map(async item => {
        const source = item.evidence.contextSource;
        let values = catalogFields(item.values);
        if (source && !item.catalog) {
          const { id, revision, digest } = source.dataset;
          const versionKey = id + '@' + revision;
          let version = versions.get(versionKey);
          if (!version) {
            version = datasetsApi.get(projectId, id, revision, request.signal);
            versions.set(versionKey, version);
          }
          const dataset = await version;
          const row = dataset.cases.find(candidate => candidate.id === source.caseId);
          if (dataset.digest !== digest || !row || !hasEvaluationCatalog(row.values)) {
            throw new Error(t(key + 'catalogChanged'));
          }
          values = catalogFields(row.values);
        }
        return { input: item.input.trim(), expectedOutput: item.answer, values };
      }));
      const draft: DatasetDraft = {
        name: datasetName.trim() || fallback,
        description: t(key + 'savedDatasetDescription', { name: name.trim() || t(key + 'experimentNameFallback') }).slice(0, 200),
        targetAgent: agentName, datasetKind: 'ideal_output',
        fields: [
          { key: 'available_tools', label: t(key + 'availableTools'), type: 'json' },
          { key: 'available_skills', label: t(key + 'availableSkills'), type: 'json' },
        ],
        cases: rows,
      };
      const digest = JSON.stringify(draft);
      if (operation.current?.digest !== digest) operation.current = { digest, id: crypto.randomUUID() };
      const savedDataset = await datasetsApi.create(projectId, draft, operation.current.id, request.signal);
      if (!request.signal.aborted) { setSaved(savedDataset); dialog.current?.close(); }
    } catch (failure) {
      if (!request.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <>
    <Button type="button" size="sm" variant="outline" disabled={!cases.length} onClick={() => {
      operation.current = undefined;
      setDatasetName('');
      setError('');
      dialog.current?.showModal();
    }}><Save size={14} />{t(key + 'saveAsDataset')}</Button>
    {saved && <p role="status"><Link href={'/dataset/' + encodeURIComponent(saved.id)} className="text-xs text-primary underline">
      {t(key + 'datasetSaved', { name: saved.name, count: saved.caseCount })}
    </Link></p>}
    <dialog ref={dialog} aria-labelledby={title} onCancel={event => { if (busy) event.preventDefault(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-lg border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-foreground/25">
      <h3 className="font-semibold" id={title}>{t(key + 'saveAsDataset')}</h3>
      <p className="my-2 text-sm text-foreground-muted">{t(key + 'saveDatasetSummary', { count: cases.length })}</p>
      <label className="block space-y-1 text-sm">
        <span>{t(key + 'datasetName')}</span>
        <Input value={datasetName} placeholder={fallback} maxLength={50} disabled={busy}
          onChange={event => setDatasetName(event.target.value)} onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void save();
          }} />
      </label>
      {error && <p className="mt-2 text-sm text-error" role="alert">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => dialog.current?.close()}>{t('common.cancel')}</Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => void save()}>{t(busy ? key + 'savingDataset' : key + 'saveDataset')}</Button>
      </div>
    </dialog>
  </>;
}

export function TraceExpectedAnswers({ projectId, name, agentName, dataset, cases, datasets, nextDatasetPage, loadingDatasets, onLoadDatasets,
  mappings, onApply }: {
  projectId: string;
  name: string;
  agentName: string;
  dataset?: DatasetVersion;
  cases: readonly ReferenceCase[];
  datasets: readonly DatasetSummary[];
  nextDatasetPage?: string;
  loadingDatasets: boolean;
  onLoadDatasets: () => void;
  mappings: ReadonlyMap<string, ExperimentEvidence>;
  onApply: (updates: ReadonlyMap<string, ExperimentEvidence>) => void;
}) {
  const { t } = useI18n();
  const editor = useId();
  const previews = useTracePreviews(projectId, mappings);
  const [expanded, setExpanded] = useState<string>();
  const [draft, setDraft] = useState('');
  const selected = cases.flatMap(item => {
    const evidence = mappings.get(item.id);
    if (!evidence) return [];
    const preview = previews?.get(item.id);
    const input = dataset ? item.input : preview?.input ?? '';
    return [{ ...item, evidence, input, preview, answer: evidence.referenceOutput ?? item.expectedOutput,
      catalog: Boolean(item.values && hasEvaluationCatalog(item.values)) }];
  });
  const annotated = selected.filter(item => item.answer.trim()).length;
  const catalogCount = selected.filter(item => item.catalog || item.evidence.contextSource).length;
  const targets = selected.flatMap(item => item.preview && (item.preview.input || item.input) ? [{
    caseId: item.id, traceInput: item.preview.input || item.input, evidence: item.evidence, hasCatalog: item.catalog,
  }] : []);
  const reusable = selected.filter(item => item.input.trim() && (item.answer.trim() || item.catalog || item.evidence.contextSource));
  function update(evidence: ExperimentEvidence, referenceOutput?: string) {
    onApply(new Map([[evidence.caseId, { ...evidence, referenceOutput }]]));
    setExpanded(undefined);
  }

  return <section className="space-y-3">
    <h2 className="sr-only">{t('evaluation.experimentWizard.expectedAnswers')}</h2>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
      <p className="max-w-[620px] grow basis-64 text-xs leading-relaxed text-foreground-secondary">
        {t('evaluation.experimentReferenceImport.description')} {t('evaluation.experimentWizard.referenceOverrideScope')}
      </p>
      <div className="flex items-center gap-2 text-[11px] text-foreground-muted">
        <progress className="h-2 w-24 accent-primary" aria-label={t(key + 'annotationProgress')} max={selected.length || 1} value={annotated} />
        <span>{t(key + 'traceCoverage', { annotated, catalog: catalogCount, total: selected.length })}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ExperimentReferenceImport projectId={projectId} baseDatasetId={dataset?.id} datasets={datasets}
          nextDatasetPage={nextDatasetPage} loadingDatasets={loadingDatasets} onLoadDatasets={onLoadDatasets}
          targets={targets} onApply={onApply} />
        <SaveReferenceDataset projectId={projectId} name={name} agentName={agentName} cases={reusable} />
      </div>
    </div>
    {!selected.length && <p className="text-sm text-foreground-muted">{t(key + 'noSelectedCases')}</p>}
    <ul className="space-y-2">
      {selected.map(({ id, input, answer, expectedOutput, values, evidence, preview, catalog }) => {
        const open = id === expanded;
        const annotation = Boolean(answer.trim());
        const hasCatalog = catalog || Boolean(evidence.contextSource);
        const copyable = preview?.output !== undefined && preview.output.length <= 200_000 && !preview.output.includes('\0');
        return <li key={id} className="overflow-hidden rounded-[10px] border border-border">
          <div className="flex flex-wrap items-center gap-2.5 px-3 py-2.5">
            <div className="min-w-0 flex-1 basis-40">
              <p className="truncate text-[13px] font-bold" title={input}>{preview?.input || input || evidence.traceId}</p>
              <DatasetCaseRules values={values} />
              <p className="truncate text-[11px] text-foreground-muted" title={preview?.output}>
                {t(key + 'actualOutput')} {preview?.output || (preview === undefined ? t(key + 'loadingTrace') :
                  preview === null ? t(key + 'traceUnavailable') : missing)}
              </p>
              {annotation && !open && <p className="truncate text-[11px] text-success" title={answer}>
                {t('evaluation.experimentWizard.expectedOutput')} {answer}
              </p>}
              {dataset && evidence.referenceOutput !== undefined && <details className="text-[11px] text-foreground-muted">
                <summary className="cursor-pointer">{t('evaluation.experimentWizard.seeOriginalAnswer')} · v{dataset.revision}</summary>
                <p className="whitespace-pre-wrap break-words">{expectedOutput || missing}</p>
              </details>}
            </div>
            <span className={caseStatus(annotation)}>{t(key + (annotation ? 'annotated' : 'notAnnotated'))}</span>
            <span className={caseStatus(hasCatalog)}>{t(catalog ? key + 'catalogAvailable' : evidence.contextSource
              ? 'evaluation.experimentReferenceImport.catalogImported' : key + 'noCatalog')}</span>
            {evidence.contextSource && <Button type="button" size="sm" variant="ghost" onClick={() => {
              const { contextSource, ...rest } = evidence;
              onApply(new Map([[id, rest]]));
            }}>{t('evaluation.experimentReferenceImport.removeCatalog')}</Button>}
            <Button type="button" size="sm" variant="outline" aria-expanded={open} disabled={preview === undefined} onClick={() => {
              setExpanded(open ? undefined : id);
              if (!open) setDraft(annotation ? answer : copyable ? preview.output! : '');
            }}>{!open && <Pencil size={13} />}{t(open ? key + 'collapse' : 'evaluation.experimentWizard.annotateReference')}</Button>
          </div>
          {open && <div className="space-y-2 border-t border-border bg-background-secondary px-3 py-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={editor} className="text-xs font-semibold">{t('evaluation.experimentWizard.expectedOutput')}</label>
              <Button type="button" size="sm" variant="outline" disabled={!copyable} onClick={() => setDraft(preview?.output ?? '')}>
                {t('evaluation.experimentWizard.prefillActualOutput')}
              </Button>
            </div>
            <textarea id={editor} className="min-h-24 w-full rounded-md border border-border bg-background p-2 text-sm"
              value={draft} onChange={event => setDraft(event.target.value)} maxLength={200_000} />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={draft.includes('\0')} onClick={() => {
                const value = draft.trim() ? draft : '';
                update(evidence, value === expectedOutput ? undefined : value);
              }}>{t('common.save')}</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => update(evidence, '')}>{t(key + 'clearAnnotation')}</Button>
              {dataset && evidence.referenceOutput !== undefined && <Button type="button" size="sm" variant="outline" onClick={() => update(evidence)}>
                {t('evaluation.experimentWizard.restoreOriginalAnswer')}
              </Button>}
            </div>
          </div>}
        </li>;
      })}
    </ul>
  </section>;
}

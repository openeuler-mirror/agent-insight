'use client';

import { FlowPage } from './ExperimentFlow';

import Link from 'next/link';
import { Pencil, Save } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import type { Translate } from '@/i18n/messages';
import type { FaultMode } from '@/lib/api/modules/evaluation/benchmark';
import { createEvaluationClient, type DatasetDraft, type DatasetSummary, type DatasetVersion, type ExperimentEvidence } from '@/lib/api/modules/evaluation/evaluation';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { readConversationPreview, reliabilityCaseFaultLabel, truncateCasePreview } from '@/lib/modules/evaluation/dataset-presentation';
import { reliabilityConditionLabel, type ReliabilitySlot } from '@/lib/modules/evaluation/harbor-reliability';
import { experimentTraceInput, experimentTraceOutput, hasEvaluationCatalog } from '@/lib/modules/evaluation/experiment-reference-import';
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
type TraceSelection = Pick<ExperimentEvidence, 'caseId' | 'traceId' | 'revision' | 'spanId' | 'executionSpanId'>;
type Preview = { input: string; output?: string };
type PreparedCase = ReferenceCase & { evidence: ExperimentEvidence; input: string; answer: string; catalog: boolean };

function useTracePreviews(projectId: string, mappings: ReadonlyMap<string, ExperimentEvidence>) {
  const selectionKey = JSON.stringify([...mappings.values()].map(({ caseId, traceId, revision, spanId, executionSpanId }) => ({
    caseId, traceId, revision, spanId, executionSpanId,
  })));
  const [latest, setLatest] = useState<{ key: string; previews: Map<string, Preview | null> }>();
  useEffect(() => {
    const request = new AbortController();
    const selections = JSON.parse(selectionKey) as TraceSelection[];
    const groups = new Map<string, TraceSelection[]>();
    for (const selection of selections) {
      const key = selection.traceId + ':' + (selection.executionSpanId ?? '');
      const group = groups.get(key);
      if (group) group.push(selection);
      else groups.set(key, [selection]);
    }
    const entries = [...groups.entries()];
    const previews = new Map<string, Preview | null>();
    const stateKey = projectId + selectionKey;
    async function load() {
      for (let start = 0; start < entries.length && !request.signal.aborted; start += 6) {
        await Promise.all(entries.slice(start, start + 6).map(async ([, cases]) => {
          try {
            const detail = await tracesApi.detail(projectId, cases[0].traceId, request.signal, cases[0].executionSpanId);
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

function ruleLines(rule: Record<string, unknown>, expectedOutput: string, t: Translate) {
  const textList = (value: unknown) => Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  const rows = (value: unknown) => Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item)) : [];
  const forbidden = textList(rule.forbiddenTools);
  const order = textList(rule.toolOrder);
  const match = rule.outputMatch === 'exact' || rule.outputMatch === 'contains' ? rule.outputMatch : undefined;
  return [
    ...(match && expectedOutput ? [t(key + 'ruleOutputMatch', {
      mode: t('evaluation.datasetParity.' + (match === 'exact' ? 'exactMatch' : 'containsMatch')),
    })] : []),
    ...(typeof rule.contains === 'string' ? [t(key + 'ruleContains', { value: rule.contains })] : []),
    ...(typeof rule.pattern === 'string' && rule.pattern ? [t(key + 'rulePattern', { value: rule.pattern })] : []),
    ...(typeof rule.expectedSkill === 'string' && rule.expectedSkill ? [t(key + 'ruleSkill', { value: rule.expectedSkill })] : []),
    ...(typeof rule.state === 'string' && rule.state ? [t(key + 'ruleState', { value: rule.state })] : []),
    ...rows(rule.requiredTools).flatMap(tool => typeof tool.name === 'string' ? [
      t(key + 'ruleRequiredTool', { name: tool.name }) + (tool.arguments == null ? ''
        : t(key + 'ruleToolArguments', { value: JSON.stringify(tool.arguments) })),
    ] : []),
    ...(forbidden.length ? [t(key + 'ruleForbiddenTools', { value: forbidden.join(t(key + 'ruleListSeparator')) })] : []),
    ...(order.length ? [t(key + 'ruleToolOrder', { value: order.join(' → ') })] : []),
    ...rows(rule.fields).flatMap(field => typeof field.path === 'string' ? [[
      t(key + 'ruleField', { path: field.path, required: t(key + (field.required === false ? 'ruleOptional' : 'ruleRequired')) }),
      ...(typeof field.type === 'string' ? [field.type] : []),
      ...(Object.hasOwn(field, 'equals') ? [t(key + 'ruleEquals', { value: JSON.stringify(field.equals) })] : []),
      ...(typeof field.min === 'number' ? [t(key + 'ruleMinimum', { value: field.min })] : []),
      ...(typeof field.max === 'number' ? [t(key + 'ruleMaximum', { value: field.max })] : []),
      ...(Array.isArray(field.enum) ? [t(key + 'ruleEnum', { value: JSON.stringify(field.enum) })] : []),
    ].join(t(key + 'ruleListSeparator'))] : []),
  ];
}

function AnswerPopover({ label, title, compact = false, children }: {
  label: string;
  title: string;
  compact?: boolean;
  children: ReactNode;
}) {
  const popoverId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const button = trigger.current;
    const content = panel.current;
    if (!open || !button || !content) return;
    const reposition = () => {
      const anchor = button.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const above = anchor.top - 14;
      const below = clientHeight - anchor.bottom - 14;
      const preferAbove = content.scrollHeight > below && above > below;
      content.style.left = Math.max(8, Math.min(anchor.left, clientWidth - content.offsetWidth - 8)) + 'px';
      content.style.top = preferAbove ? 'auto' : anchor.bottom + 6 + 'px';
      content.style.bottom = preferAbove ? clientHeight - anchor.top + 6 + 'px' : 'auto';
      content.style.maxHeight = Math.max(0, Math.min(clientHeight * (compact ? 0.6 : 0.7), preferAbove ? above : below)) + 'px';
    };
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, compact]);

  return <>
    <Button ref={trigger} type="button" variant={compact ? 'ghost' : 'outline'} size="sm" className={compact ? undefined : 'mt-1'}
      popoverTarget={popoverId} aria-controls={popoverId} aria-expanded={open}>
      {label}
    </Button>
    <div ref={panel} id={popoverId} popover="auto" role="dialog" aria-label={title}
      onToggle={event => setOpen(event.newState === 'open')}
      className={'fixed inset-auto m-0 overflow-auto overscroll-contain rounded-md border border-card-border bg-card p-4 text-card-foreground shadow-sm ' +
        (compact ? 'max-h-[60vh] w-[min(90vw,32rem)]' : 'max-h-[70vh] w-[min(90vw,42rem)]')}>
      {children}
    </div>
  </>;
}

function DatasetCaseRules({ values, datasetId }: { values?: ReferenceCase['values']; datasetId?: string }) {
  const { t } = useI18n();
  const savedTurns = values?.turns;
  if (savedTurns === undefined) return null;
  const turns = readConversationPreview(savedTurns);
  if (!turns) return <span className="block text-xs text-error">{t(key + 'invalidConversationRules')}</span>;
  const title = t(key + 'conversationRulesTitle');
  return <div><AnswerPopover label={t(key + 'conversationRules', { count: turns.length })} title={title}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <b className="text-sm">{title}</b>
        {datasetId && <Link href={'/dataset/' + encodeURIComponent(datasetId)} className="text-xs text-primary">
          {t(key + 'editConversationDataset')}
        </Link>}
      </div>
      <p className="mb-3 text-xs text-foreground-muted">{t(key + 'conversationRulesSnapshot')}</p>
      <div className="grid gap-3">{turns.map((turn, index) => {
        const checks = ruleLines(turn.expectation, turn.expectedOutput, t);
        return <section key={turn.id} className="rounded-md border border-border p-3 text-xs">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <b>{t('evaluation.datasetParity.turnNumber', { number: index + 1 })}</b>
            {!turn.expectation.outputMatch && checks.length > 0 && <span className="text-foreground-muted">
              {t(key + (turn.expectation.blocking === false ? 'historicalRules' : 'historicalBlockingRules'))}
            </span>}
          </div>
          <dl className="grid gap-1.5">
            <dt className="text-foreground-muted">{t('evaluation.datasetWorkspace.input')}</dt>
            <dd className="whitespace-pre-wrap wrap-anywhere">{turn.input}</dd>
            <dt className="text-foreground-muted">{t('evaluation.datasetWorkspace.referenceOutput')}</dt>
            <dd className="whitespace-pre-wrap wrap-anywhere">{turn.expectedOutput || t(key + 'unconfiguredOutput')}</dd>
          </dl>
          <div className="mt-2 border-t border-border pt-2">{checks.length
            ? <ul className="grid list-disc gap-1 pl-4">{checks.map((text, i) => <li key={i} className="whitespace-pre-wrap wrap-anywhere">{text}</li>)}</ul>
            : <span className="text-foreground-muted">{t(key + 'noDeterministicRules')}</span>}
          </div>
        </section>;
      })}</div>
  </AnswerPopover></div>;
}

export function DatasetExpectedAnswers({ cases, dataset, comparison = false, faultModes, reliabilitySlots }: {
  cases: readonly ReferenceCase[];
  dataset?: DatasetVersion;
  comparison?: boolean;
  faultModes?: readonly FaultMode[];
  reliabilitySlots?: readonly ReliabilitySlot[];
}) {
  const { t, locale } = useI18n();
  const heading = 'whitespace-nowrap border-b border-border px-3 py-[9px] text-[10.5px] font-semibold uppercase tracking-[0.045em] text-foreground-muted';
  const cell = 'border-b border-border px-3 py-[9px] align-middle text-[12.5px] text-foreground-secondary';
  if (dataset?.benchmark) {
    const selected = new Set(cases.map(item => item.id));
    const selectedCases = dataset.cases.filter(item => selected.has(item.id));
    const panel = dataset.benchmark.presentation?.referencePanel;
    const title = panel?.title || t('evaluation.benchmarkExperimentForm.referenceTitle', { name: dataset.benchmark.displayName });
    const rows = reliabilitySlots
      ? selectedCases.flatMap(item => reliabilitySlots.map(slot => ({ item, slot })))
      : selectedCases.map(item => ({ item, slot: undefined as ReliabilitySlot | undefined }));
    return <section>
      <h2 className="mb-1 text-sm font-extrabold">
        {t(reliabilitySlots ? 'evaluation.reliability.confirmPlannedRuns' : 'evaluation.benchmarkExperimentForm.confirmContract')}
      </h2>
      {reliabilitySlots && (
        <p className="mb-2 text-xs font-medium text-foreground-secondary">
          {t('evaluation.reliability.plannedRunsSummary', {
            tasks: selectedCases.length,
            total: rows.length,
          })}
        </p>
      )}
      {panel?.description && <p className="mb-3 text-xs leading-[1.6] text-foreground-secondary">
        {evaluationPublicText(panel.description)}
      </p>}
      <div className="mb-3 rounded-[10px] border border-primary-subtle-border bg-primary-subtle px-3.5 py-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h3 className="text-[12.5px] font-bold text-primary">{evaluationPublicText(title)}</h3>
          <span className={chip + ' border-transparent bg-background-secondary text-foreground-secondary'}>
            {t('evaluation.benchmarkExperimentForm.datasetBound')}
          </span>
          <span className={chip + ' border-transparent bg-background-secondary text-foreground-secondary'}>
            {t('evaluation.datasetParity.readOnly')}
          </span>
        </div>
        <p className="text-[11.5px] leading-[1.65] text-foreground-secondary">
          {t('evaluation.benchmarkExperimentForm.hiddenReferenceDescription')}
        </p>
      </div>
      <div className="max-h-[420px] overflow-auto rounded-[10px] border border-border">
        <table className="w-full min-w-[460px] border-collapse text-left">
          <thead className="sticky top-0 z-[1] bg-background-secondary"><tr>
            <th scope="col" className={heading}>{t('evaluation.experimentWorkspace.case')}</th>
            {reliabilitySlots && <th scope="col" className={heading}>{t('evaluation.reliability.perturbationColumn')}</th>}
            <th scope="col" className={heading}>{t('evaluation.benchmarkExperimentForm.referenceContract')}</th>
          </tr></thead>
          <tbody>{rows.map(({ item, slot }) => <tr key={slot ? `${item.id}:${slot.condition}:${slot.repeat}` : item.id}>
            <td className={cell + ' w-[50%] break-all font-mono text-foreground'}>{item.externalCaseId || item.id}</td>
            {slot && <td className={cell}>{reliabilityConditionLabel(slot.condition, slot.repeat, t)}</td>}
            <td className={cell}><span className={caseStatus(true)}>
              {t('evaluation.benchmarkExperimentForm.hiddenReference')}
            </span></td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>;
  }

  const covered = cases.filter(item => item.expectedOutput.trim()).length;
  const reliability = dataset?.datasetKind === 'reliability';
  return <section className="space-y-3">
    <h2 className="mb-1 text-sm font-extrabold">{t(key + 'checkDatasetAnswers')}</h2>
    <p className="text-xs leading-[1.6] text-foreground-secondary">{t(key + (comparison ? 'comparisonDatasetReference' :
      reliability ? 'reliabilityBeforeExecution' : 'beforeExecution'))}</p>
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background-secondary px-3 py-2.5 text-xs">
      <b>{t(key + 'datasetCoverage', { covered, total: cases.length })}</b>
      <span className="text-foreground-muted">{t(key + (covered === cases.length ? 'coverageComplete' : 'coverageIncomplete'))}</span>
    </div>
    <div className="max-h-[420px] overflow-auto rounded-[10px] border border-border">
      <table className="w-full min-w-[820px] border-collapse text-left">
        <thead className="sticky top-0 z-[1] bg-background-secondary"><tr>
          <th scope="col" className={heading}>{t(key + 'taskInput')}</th>
          {reliability && <th scope="col" className={heading}>{t(key + 'faultType')}</th>}
          <th scope="col" className={heading}>{t('evaluation.experimentWizard.expectedAnswers')}</th>
          <th scope="col" className={heading}>{t(key + 'status')}</th>
        </tr></thead>
        <tbody>{cases.map(item => <tr key={item.id}>
          <td className={cell + ' max-w-[320px] break-words text-foreground'} title={item.input}>
            {truncateCasePreview(item.input, 90)}<DatasetCaseRules values={item.values} datasetId={dataset?.id} />
          </td>
          {reliability && <td className={cell}>{reliabilityCaseFaultLabel(item.values, faultModes, locale) || missing}</td>}
          <td className={cell + ' max-w-[360px] break-words'} title={item.expectedOutput}>{truncateCasePreview(item.expectedOutput, 110)}</td>
          <td className={cell}><span className={caseStatus(Boolean(item.expectedOutput.trim()))}>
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
      if (operation.current?.digest !== digest) operation.current = { digest, id: requestUuid() };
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
  const [page,setPage] = useState(1);
  const [draft, setDraft] = useState('');
  const selected = cases.flatMap(item => {
    const evidence = mappings.get(item.id);
    if (!evidence) return [];
    const preview = previews?.get(item.id);
    const input = dataset ? item.input : preview?.input ?? '';
    return [{ ...item, evidence, input, preview, answer: evidence.referenceOutput ?? item.expectedOutput,
      catalog: Boolean(item.values && hasEvaluationCatalog(item.values)) }];
  });
  const pages = Math.max(1, Math.ceil(selected.length/6));
  const current = Math.min(page, pages);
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
      {selected.slice((current-1)*6,current*6).map(({ id, input, answer, expectedOutput, values, evidence, preview, catalog }) => {
        const open = id === expanded;
        const annotation = Boolean(answer.trim());
        const hasCatalog = catalog || Boolean(evidence.contextSource);
        const copyable = preview?.output !== undefined && preview.output.length <= 200_000 && !preview.output.includes('\0');
        return <li key={id} className="overflow-hidden rounded-[10px] border border-border">
          <div className="flex flex-wrap items-center gap-2.5 px-3 py-2.5">
            <div className="min-w-0 flex-1 basis-40">
              <p className="truncate text-[13px] font-bold" title={input}>{preview?.input || input || evidence.traceId}</p>
              <DatasetCaseRules values={values} datasetId={dataset?.id} />
              <p className="truncate text-[11px] text-foreground-muted" title={preview?.output}>
                {t(key + 'actualOutput')} {preview?.output || (preview === undefined ? t(key + 'loadingTrace') :
                  preview === null ? t(key + 'traceUnavailable') : missing)}
              </p>
              {annotation && !open && <p className="truncate text-[11px] text-success" title={answer}>
                {t('evaluation.experimentWizard.expectedOutput')} {answer}
              </p>}
              {dataset && evidence.referenceOutput !== undefined && evidence.referenceOutput !== expectedOutput &&
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-foreground-secondary">
                  <span>{t(key + 'referenceOverrideNotice', { version: dataset.revision })}</span>
                  <AnswerPopover compact label={t('evaluation.experimentWizard.seeOriginalAnswer')}
                    title={t(key + 'originalAnswerTitle', { version: dataset.revision })}>
                    <b className="text-xs">{t(key + 'originalAnswerTitle', { version: dataset.revision })}</b>
                    <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-xs">{expectedOutput || t(key + 'originalAnswerEmpty')}</p>
                  </AnswerPopover>
                </div>}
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
    <FlowPage page={current} count={pages} onPage={setPage} />
  </section>;
}

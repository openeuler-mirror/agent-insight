'use client';

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, RefreshCw, Upload } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Input } from '@/components/shared/ui/input';
import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { benchmarkColumnText, createBenchmarkClient, type FaultMode } from '@/lib/api/modules/evaluation/benchmark';
import { createEvaluationClient, type DatasetVersion } from '@/lib/api/modules/evaluation/evaluation';
import { createDatasetDraftClient, type DatasetDraftSnapshot } from '@/lib/api/modules/evaluation/dataset-drafts';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { datasetCaseTrajectory, datasetDetailHref, editableDataset, newDatasetCase, uploadedDatasetFields, type DatasetCase, type DatasetField } from '@/lib/modules/evaluation/dataset-presentation';
import { useI18n } from '@/i18n/provider';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import type { Translate } from '@/i18n/messages';
import { DatasetDefinitionDialog } from './DatasetDefinitionDialog';
import { DeleteDataset } from './DatasetGeneration';
import { canEditMetadata, kindLabel } from './DatasetCatalog';
import { BatchCaseImport, CaseEditor, FieldEditor } from './DatasetItemDialogs';
import styles from './DatasetItems.module.css';

const api = createEvaluationClient();
const drafts = createDatasetDraftClient();
const benchmarkApi = createBenchmarkClient();
const faultErrors: Record<string, string> = {
  DATASET_FAULT_MODE_REQUIRED: 'evaluation.datasetWorkspace.faultModeRequired',
  DATASET_FAULT_MODE_UNKNOWN: 'evaluation.datasetWorkspace.faultModeUnknown',
  DATASET_FAULT_SUBMODE_INVALID: 'evaluation.datasetWorkspace.faultSubmodeInvalid',
  DATASET_FAULT_PARAMETER_INVALID: 'evaluation.datasetWorkspace.faultParameterInvalid',
  DATASET_FAULT_REGISTRY_UNAVAILABLE: 'evaluation.datasetWorkspace.faultRegistryUnavailable',
};

function TooltipCell({
  shortText,
  fullText,
  tdStyle,
  onClick,
}: {
  shortText: string;
  fullText: string;
  tdStyle?: CSSProperties;
  onClick?: () => void;
}) {
  const tooltipId = useId();
  const hasPreview = fullText !== '' && shortText !== fullText;
  const [show, setShow] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const tdRef = useRef<HTMLTableCellElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHide = () => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const showTooltip = () => {
    if (!hasPreview) return;
    cancelHide();
    setRect(tdRef.current?.getBoundingClientRect() ?? null);
    setShow(true);
  };

  const scheduleHide = () => {
    cancelHide();
    hideTimerRef.current = setTimeout(() => setShow(false), 150);
  };

  useEffect(() => () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
  }, []);

  return (
    <td
      ref={tdRef}
      style={tdStyle}
      onMouseEnter={showTooltip}
      onMouseLeave={scheduleHide}
      onBlur={scheduleHide}
      onFocus={showTooltip}
      onKeyDown={event => { if (event.key === 'Escape') setShow(false); }}
      onClick={onClick}
      tabIndex={hasPreview && !onClick ? 0 : undefined}
      aria-describedby={show && rect ? tooltipId : undefined}
    >
      {onClick ? <button type="button" className={styles.cellText} style={{ color: 'inherit', textAlign: 'left' }}>{shortText}</button>
        : <span className={styles.cellText}>{shortText}</span>}
      {show && rect && fullText && createPortal(
        <div role="tooltip" id={tooltipId}
          style={{
            position: 'fixed',
            ...(window.innerHeight - rect.bottom > Math.min(160, rect.top)
              ? { top: rect.bottom + 6 } : { bottom: window.innerHeight - rect.top + 6 }),
            left: Math.max(8, Math.min(rect.left, window.innerWidth - 448)),
            zIndex: 9999,
            background: 'var(--card-bg)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            padding: '10px 14px',
            fontSize: 14,
            lineHeight: 1.6,
            maxWidth: 'min(440px, calc(100vw - 16px))',
            maxHeight: 320,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
            color: 'var(--foreground)',
            pointerEvents: 'auto',
            userSelect: 'text',
          }}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          onMouseDown={event => event.stopPropagation()}
          onClick={event => event.stopPropagation()}
        >
          {fullText}
        </div>, document.body,
      )}
    </td>
  );
}

function datasetFormError(t: Translate, error: unknown) {
  if (error instanceof ApiRequestError && Object.hasOwn(faultErrors, error.details.code)) {
    return t('web.errors.request.details', {
      message: t(faultErrors[error.details.code]), code: error.details.code,
      errorId: error.details.error_id, requestId: error.details.request_id,
    });
  }
  return errorMessage(error);
}

function HarborTaskTable({ cases, caseId }: { cases: DatasetCase[]; caseId?: string }) {
  const { t } = useI18n();
  const [expandedId, setExpandedId] = useState<string>();

  return <div className={styles.tableScroll}>
    <table className={`${styles.dataTable} ${styles.harborTable}`}>
      <thead><tr>
        <th scope="col">{t('evaluation.datasetParity.harborTaskIdentifier')}</th>
        <th scope="col">{t('evaluation.datasetParity.harborTaskInstruction')}</th>
      </tr></thead>
      <tbody>
        {cases.length === 0 && <tr><td colSpan={2}>{t('evaluation.datasetParity.harborNoTasks')}</td></tr>}
        {cases.map(item => {
          const expanded = expandedId === item.id;
          const task = item.externalCaseId || benchmarkColumnText(item, 'values.externalCaseId') || item.id;
          const instructionId = 'instruction-' + item.id;
          const text = item.input.trim();
          const preview = text.length > 160 ? text.slice(0, 160) + '…' : text || '—';
          return <tr key={item.id} id={'case-' + item.id} data-case-row={item.id}
            className={caseId === item.id ? styles.caseHighlight : undefined}
            onClick={() => setExpandedId(expanded ? undefined : item.id)}>
            <td><button type="button" className={styles.taskToggle} aria-expanded={expanded} aria-controls={instructionId}
              aria-label={t(expanded ? 'evaluation.datasetParity.harborCollapseInstruction' : 'evaluation.datasetParity.harborExpandInstruction', { task })}>
              {task}
            </button></td>
            <td><div id={instructionId} className={expanded ? styles.fullInstruction : styles.cellText}>
              {expanded ? item.input : preview}
            </div></td>
          </tr>;
        })}
      </tbody>
    </table>
  </div>;
}

function BenchmarkCases({ dataset, caseId }: { dataset: DatasetVersion; caseId?: string }) {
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
      <div><dt className="font-medium">{t('evaluation.datasetWorkspace.dataSource')}</dt><dd>{evaluationPublicText(benchmark.displayName)}</dd></div>
      <div><dt className="font-medium">{t('evaluation.datasetWorkspace.evaluators')}</dt><dd>{presentation?.evaluator?.displayName ? evaluationPublicText(presentation.evaluator.displayName) : t('evaluation.experimentForm.officialDatasetEvaluator')}</dd></div>
      <div><dt className="font-medium">{t('evaluation.datasetWorkspace.status')}</dt><dd>{benchmark.status}</dd></div>
    </dl>}
    {presentation?.evaluator?.description && <p className="text-sm text-foreground-muted">{evaluationPublicText(presentation.evaluator.description)}</p>}
    {presentation?.referencePanel && <details className="text-sm">
      <summary className="cursor-pointer">{evaluationPublicText(presentation.referencePanel.title)}</summary><p>{evaluationPublicText(presentation.referencePanel.description)}</p>
    </details>}
    <Input aria-label={t('evaluation.datasetWorkspace.filterCases')} placeholder={caseTable?.searchPlaceholder ? evaluationPublicText(caseTable.searchPlaceholder) : t('evaluation.datasetWorkspace.filterCases')} value={query} onChange={event => setQuery(event.target.value)} />
    {cases.length ? <div className="overflow-auto rounded-lg border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-background-secondary text-foreground-muted"><tr>
          {columns.map(column => <th key={column.path} className="p-3">{column.label}</th>)}
        </tr></thead>
        <tbody>{cases.map(item => <tr key={item.id} id={'case-' + item.id} className={caseId === item.id ? styles.caseHighlight : 'border-t border-border'}>
          {columns.map(column => {
            const value = benchmarkColumnText(item, column.path, 'format' in column ? column.format : undefined);
            return <TooltipCell key={column.path} fullText={value}
              shortText={column.truncate && value.length > column.truncate ? value.slice(0, column.truncate) + '…' : value || (column.path === 'externalCaseId' ? item.id : '—')}
              tdStyle={{ padding: 12, ...(column.type === 'code' && { fontFamily: 'monospace' }) }} />;
          })}
        </tr>)}</tbody>
      </table>
    </div> : <p className="text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.noMatchingCases')}</p>}
  </section>;
}

type Content = Pick<DatasetVersion, 'fields' | 'cases'>;
type Editor = { type: 'case'; item: DatasetCase; editing: boolean } | { type: 'field' | 'import' | 'definition' };

function columnValue(item: DatasetCase, field: DatasetField): string {
  const value = field.key === 'input' ? item.input : field.key === 'reference_output' ? item.expectedOutput :
    field.key === 'trajectory' ? datasetCaseTrajectory(item) : item.values[field.key];
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
}

function FaultModeGuide({ modes, cases, error, loading }: { modes: FaultMode[]; cases: DatasetCase[]; error: string; loading: boolean }) {
  const { t, locale } = useI18n();
  const groups = new Map<string, Set<string>>();
  for (const item of cases) {
    const { fault_injection_type: mode, submode } = item.values;
    if (typeof mode !== 'string' || !mode) continue;
    if (!groups.has(mode)) groups.set(mode, new Set());
    groups.get(mode)!.add(typeof submode === 'string' ? submode : '');
  }
  if (loading) return <p className="p-4 text-sm text-foreground-muted" role="status">{t('evaluation.datasetWorkspace.loadingFaultModes')}</p>;
  if (error) return <p className="p-4 text-sm text-error" role="alert">{error}</p>;
  return <div className={styles.guidePanel}>
    <div className={styles.guideIntro}>{t('evaluation.datasetParity.faultGuideIntro')}</div>
    <div className={styles.tableScroll}>
      <table className={`${styles.dataTable} ${styles.guideTable}`}>
        <thead><tr>
          <th>{t('evaluation.datasetWorkspace.faultMode')}</th><th>{t('evaluation.datasetParity.submode')}</th>
          <th>{t('evaluation.datasetParity.injectionMethod')}</th><th>{t('evaluation.datasetParity.description')}</th>
        </tr></thead>
        <tbody>
          {groups.size === 0 ? <tr><td colSpan={4} className={styles.emptyCell}>{t('evaluation.datasetParity.noFaultModes')}</td></tr> :
            [...groups].flatMap(([id, submodes]) => {
              const mode = modes.find(item => item.id === id);
              const modeName = mode && locale === 'en' ? mode.nameEn ?? mode.name : mode?.name;
              return [...submodes].map((submodeId, index) => {
                const submode = mode?.submodes.find(item => item.id === submodeId);
                return <tr key={id + ':' + submodeId}>
                  {index === 0 && <td rowSpan={submodes.size} className={styles.faultGroupCell}>
                    <div className={styles.faultModeName}>{modeName || id}</div>
                    <div className={styles.faultModeSummary}>{mode?.description || '—'}</div>
                  </td>}
                  <td className={styles.submodeCell}>{submode?.name || submodeId || '—'}</td>
                  {index === 0 && <td rowSpan={submodes.size} className={styles.faultGroupCell}>
                    <span className={styles.methodBadge}>{mode?.injectionMethodLabel || mode?.injectionMethod || '—'}</span>
                  </td>}
                  <td className={styles.descriptionCell}>{submode?.description || '—'}</td>
                </tr>;
              });
            })}
        </tbody>
      </table>
    </div>
  </div>;
}

export function DatasetItems({ projectId, id, revision, caseId, fromExperiment = false }: {
  projectId: string; id: string; revision?: string; caseId?: string; fromExperiment?: boolean;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [returnBlocked, setReturnBlocked] = useState(false);
  const [head, setHead] = useState<DatasetVersion>();
  const [dataset, setDataset] = useState<DatasetVersion>();
  const [draft, setDraft] = useState<DatasetDraftSnapshot>();
  const [showDraft, setShowDraft] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editor, setEditor] = useState<Editor>();
  const [tab, setTab] = useState<'items' | 'fault-modes'>('items');
  const [faultCatalog, setFaultCatalog] = useState<FaultMode[]>();
  const [faultError, setFaultError] = useState('');
  const latestRequest = useRef<AbortController>(undefined);
  const saving = useRef<AbortController>(undefined);
  const submission = useRef<{ fingerprint: string; key: string }>(undefined);
  const publication = useRef<{ fingerprint: string; key: string }>(undefined);
  const viewLatest = !revision;

  const load = useCallback(async () => {
    latestRequest.current?.abort();
    const controller = new AbortController();
    latestRequest.current = controller;
    setLoading(true);
    setLoadError('');
    try {
      // A pinned revision remains readable after the head is removed.
      const selected = await api.items(projectId, id, revision, controller.signal);
      if (!controller.signal.aborted && revision && (selected.id !== id || selected.revision !== revision)) {
        router.replace(datasetDetailHref(selected.id, { revision: selected.revision, caseId, fromExperiment }));
        return;
      }

      if (controller.signal.aborted) return;
      setHead(selected);
      setDataset(selected);
      setDraft(undefined);
      if (!revision && !selected.readOnly && selected.datasetKind !== 'benchmark') {
        const result = await drafts.get(projectId, id, controller.signal);
        const base = result.draft && selected.itemsView ? await api.get(projectId, id, selected.revision, controller.signal) : selected;
        if (!controller.signal.aborted) {
          setDataset(base);
          setDraft(result.draft ?? undefined);
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) setLoadError(errorMessage(failure));
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }, [projectId, id, revision, caseId, fromExperiment, router]);

  useEffect(() => {
    void load();
    return () => { latestRequest.current?.abort(); saving.current?.abort(); };
  }, [load]);

  const reliability = dataset?.datasetKind === 'reliability';
  useEffect(() => {
    if (!reliability) return;
    const controller = new AbortController();
    benchmarkApi.faultModes(projectId, undefined, controller.signal).then(value => {
      if (!controller.signal.aborted) setFaultCatalog(value.items);
    }).catch(failure => {
      if (!controller.signal.aborted) setFaultError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [projectId, reliability]);

  useEffect(() => {
    if (!caseId || !dataset || loading || tab !== 'items') return;
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    document.getElementById('case-' + caseId)?.scrollIntoView({ behavior, block: 'center' });
  }, [caseId, dataset, loading, tab]);

  async function mutate(apply: (signal: AbortSignal) => Promise<void>) {
    if (saving.current) return;
    const controller = new AbortController();
    saving.current = controller;
    setBusy(true);
    setError('');
    try {
      await apply(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(datasetFormError(t, failure));
    } finally {
      saving.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function stage(fields: DatasetField[], cases: DatasetCase[]) {
    if (!dataset) return;
    const revision = draft?.revision ?? '0';
    const fingerprint = JSON.stringify([dataset.revision, revision, fields, cases]);
    if (submission.current?.fingerprint !== fingerprint) submission.current = { fingerprint, key: requestUuid() };
    const key = submission.current.key;
    void mutate(async signal => {
      const base = dataset.itemsView ? await api.get(projectId, id, dataset.revision, signal) : dataset;
      const original = new Set(dataset.cases);
      const byId = new Map(base.cases.map(row => [row.id, row]));
      const fullCases = cases.map(row => original.has(row) ? byId.get(row.id)! : row);
      const content = editableDataset({ ...base, fields, cases: fullCases });
      const unchanged = JSON.stringify({ fields, cases: fullCases }) === JSON.stringify({ fields: base.fields, cases: base.cases });
      if (unchanged) {
        if (draft) await drafts.discard(projectId, id, revision, signal);
        if (!signal.aborted) setDraft(undefined);
      } else {
        const result = await drafts.save(projectId, id, dataset.revision, revision, content, key, signal);
        if (!signal.aborted) { setDataset(base); setDraft(result.draft); }
      }
      if (signal.aborted) return;
      setShowDraft(true);
      setEditor(undefined);
    });
  }

  function discard() {
    if (!draft || !window.confirm(t('evaluation.datasetParity.confirmDiscardDraft'))) return;
    void mutate(async signal => {
      await drafts.discard(projectId, id, draft.revision, signal);
      if (!signal.aborted) setDraft(undefined);
    });
  }

  function publish() {
    if (!draft) return;
    if (publication.current?.fingerprint !== draft.revision) publication.current = { fingerprint: draft.revision, key: requestUuid() };
    const key = publication.current.key;
    void mutate(async signal => {
      const result = await drafts.publish(projectId, id, draft.revision, key, signal);
      if (signal.aborted) return;
      setDraft(undefined);
      setHead({ ...result, revisions: [result.revision, ...(head?.revisions ?? [dataset!.revision])] });
      setDataset(result);
      setNotice(t('evaluation.datasetParity.publishedVersion', { revision: result.revision }));
    });
  }

  function returnLink(className: string, prefix = '') {
    if (!fromExperiment) return <Link href="/dataset" className={className}>{prefix}{t('common.back')}</Link>;
    return <>
      <button type="button" className={className} onClick={() => {
        window.close();
        setReturnBlocked(true);
      }}>{prefix}{t('evaluation.experimentDataset.backToWizard')}</button>
      {returnBlocked && <span role="status" className="text-xs text-foreground-muted">
        {t('evaluation.experimentDataset.switchToWizardTab')}
      </span>}
    </>;
  }

  if (!dataset) return <>
    <WorkspaceTopBar title={t('nav.dataset')} />
    <div className="px-[22px] py-4">
      {returnLink('ai-btn-s')}
      {loadError ? <p role="alert" className="py-4 text-sm text-error">{loadError}</p> : <p role="status" className="py-4 text-sm text-foreground-muted">
        {t('evaluation.datasetWorkspace.loadingDatasets')}
      </p>}
    </div>
  </>;

  const benchmark = dataset.datasetKind === 'benchmark';
  const harbor = benchmark && dataset.benchmark?.adapterKey === 'harbor';
  const readOnly = !viewLatest || dataset.readOnly || benchmark;
  const content: Content = !readOnly && showDraft && draft ? draft.content : dataset;
  const publishedById = new Map(dataset.cases.map(item => [item.id, item]));
  const draftIds = new Set(draft?.content.cases.map(item => item.id));
  const staleDraft = Boolean(draft && draft.baseRevision !== dataset.revision);
  const canChange = !readOnly && !loading && !loadError && !busy && !staleDraft && (!draft || showDraft);
  const allFields: DatasetField[] = [
    { key: 'input', label: t('evaluation.datasetWorkspace.input'), type: 'text' },
    { key: 'reference_output', label: t('evaluation.datasetWorkspace.referenceOutput'), type: 'text' },
    ...(dataset.datasetKind === 'trajectory' ? [{ key: 'trajectory', label: t('evaluation.datasetWorkspace.referenceTrajectory'), type: 'json' as const }] : []),
    ...(reliability ? [{ key: 'fault_injection_type', label: t('evaluation.datasetWorkspace.faultMode'), type: 'text' as const }] : []),
    ...content.fields.filter(field => !['input', 'reference_output', 'trajectory', 'fault_injection_type', 'turns'].includes(field.key) &&
      (dataset.datasetKind !== 'trajectory' || field.key !== 'trace')),
  ];
  const history = head?.revisions ?? dataset.revisions ?? [head?.revision ?? dataset.revision];
  const latestRevision = history[0] ?? dataset.revision;
  const versions = history.filter(value => value !== latestRevision);
  if (revision && !versions.includes(revision)) versions.push(revision);
  const versionChoices = [
    { value: '', label: t('evaluation.datasetParity.latestVersion', { revision: latestRevision }) },
    ...versions.map(value => ({ value, label: 'v' + value })),
  ];
  const updatedAt = new Date(dataset.updatedAt);
  const updatedTime = Number.isNaN(updatedAt.valueOf()) ? '—' : updatedAt.toLocaleString('sv-SE', { hourCycle: 'h23' });

  function editItem(item: DatasetCase) {
    if (!dataset?.itemsView || draft && showDraft) { setEditor({ type: 'case', item, editing: true }); return; }
    void mutate(async signal => {
      const base = await api.get(projectId, id, dataset.revision, signal);
      const full = base.cases.find(row => row.id === item.id);
      if (!signal.aborted && full) { setDataset(base); setEditor({ type: 'case', item: full, editing: true }); }
    });
  }

  function revert(caseKey: string) {
    const published = publishedById.get(caseKey);
    if (!published) {
      stage(content.fields, content.cases.filter(item => item.id !== caseKey));
    } else if (content.cases.some(item => item.id === caseKey)) {
      stage(content.fields, content.cases.map(item => item.id === caseKey ? published : item));
    } else {
      const cases = [...content.cases];
      cases.splice(dataset!.cases.indexOf(published), 0, published);
      stage(content.fields, cases);
    }
  }

  return <>
    <WorkspaceTopBar title={t('nav.dataset')} />
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-border bg-background px-[22px] pb-2.5 pt-3.5">
        <div className="mb-2 flex flex-wrap items-center gap-2.5">
          {returnLink('ai-btn-s', '← ')}
          <span className="text-foreground-muted">/</span>
          <h1 className="text-lg font-semibold">{dataset.name}</h1>
          <span className={`rounded-full px-2.5 py-[3px] text-[11px] font-semibold ${dataset.caseCount
            ? 'bg-success-subtle text-success' : 'bg-warning-subtle text-warning'}`}>
            {t(dataset.caseCount ? 'evaluation.datasetParity.published' : 'evaluation.datasetParity.iterating')}
          </span>
          <span className="ai-badge ai-badge-gr">{harbor ? t('evaluation.datasetParity.benchmarkDataset') : kindLabel(t, dataset.datasetKind)}</span>
          {readOnly && <span className={styles.readOnlyBadge}>{t('evaluation.datasetParity.readOnly')}</span>}
          {dataset.generationSource === 'trace' && <Link className="ai-btn-s" href={'/dataset/generate?' + new URLSearchParams({ datasetId: id })}>
            {t('evaluation.datasetWorkspace.generationHistory')}
          </Link>}
          {benchmark && !harbor && <Link className="ai-btn-p" href={'/experiments/new?' + new URLSearchParams({ datasetId: id, revision: dataset.revision })}>
            {t('evaluation.datasetWorkspace.createBenchmarkExperiment')}
          </Link>}
          {viewLatest && canEditMetadata(dataset) && <button className="ai-btn-s" type="button"
            onClick={() => void mutate(async signal => {
              const full = dataset.itemsView ? await api.get(projectId, id, dataset.revision, signal) : dataset;
              if (!signal.aborted) { setDataset(full); setEditor({ type: 'definition' }); }
            })} disabled={busy || Boolean(draft)}>
            {t('evaluation.datasetParity.editInfo')}
          </button>}
          {!readOnly && <DeleteDataset projectId={projectId} id={id} name={dataset.name} revision={dataset.revision} />}
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
          <ChoiceSelect className="h-8 min-w-28 text-xs" label={t('evaluation.datasetParity.datasetVersion')}
            value={revision ?? ''} options={versionChoices}
            disabled={busy} onValueChange={value => {
              const href = datasetDetailHref(id, { revision: value, fromExperiment });
              if (fromExperiment) router.replace(href);
              else router.push(href);
            }} />
          {draft && !readOnly && <>
            {staleDraft && <span role="status" className="text-warning">{t('evaluation.datasetParity.staleDraft')}</span>}
            <span className="text-foreground-muted">{t('evaluation.datasetParity.draftVersionHint', { revision: draft.baseRevision })}</span>
            <button className="ai-btn-s" type="button" disabled={busy} onClick={() => setShowDraft(value => !value)}>
              {t(showDraft ? 'evaluation.datasetParity.viewPublished' : 'evaluation.datasetParity.resumeDraft')}
            </button>
            <button className="ai-btn-p" type="button" disabled={busy || staleDraft} onClick={publish}>{t('evaluation.datasetParity.publishDraft')}</button>
            <button className="ai-btn-s" type="button" disabled={busy} onClick={discard}>{t('evaluation.datasetParity.discardDraft')}</button>
          </>}
        </div>
        <p className="text-[12px] text-foreground-muted">{t('evaluation.datasetParity.updatedAt', { date: updatedTime })} ·{' '}
          {t('evaluation.datasetParity.itemTotal', { count: content.cases.length })}</p>
      </header>

      <main className="min-h-0 flex-1 overflow-auto px-[22px] py-3">
        {(error || loadError) && <p role="alert" className="mb-3 rounded border border-error-subtle-border bg-error-subtle p-2 text-sm text-error">{error || loadError}</p>}
        {notice && <p role="status" className="mb-2 text-sm text-foreground-muted">{notice}</p>}
        <div className={styles.tableShell}>
          <div className={styles.tableToolbar}>
            <div role="tablist" aria-label={t('nav.dataset')} className={styles.tabList}>
              <button type="button" role="tab" aria-selected={tab === 'items'}
                className={styles.tabButton + (tab === 'items' ? ' ' + styles.tabButtonActive : '')} onClick={() => setTab('items')}>
                {t('evaluation.datasetParity.items')} <span className={styles.toolbarMeta}>{content.cases.length}</span>
              </button>
              {reliability && <button type="button" role="tab" aria-selected={tab === 'fault-modes'}
                className={styles.tabButton + (tab === 'fault-modes' ? ' ' + styles.tabButtonActive : '')} onClick={() => setTab('fault-modes')}>
                {t('evaluation.datasetParity.faultGuide')}
              </button>}
            </div>
            {tab === 'items' && <div className={styles.toolbarRight}>
              <button type="button" className={styles.refreshGhost} disabled={!canChange || Boolean(draft) || dataset.generationSource === 'trace'} onClick={() => setEditor({ type: 'field' })}>
                <Plus size={15} aria-hidden />{t('evaluation.datasetParity.addField')}
              </button>
              <button type="button" className={styles.refreshGhost} disabled={busy || loading} onClick={() => void load()}>
                <RefreshCw size={15} aria-hidden />{t('evaluation.datasetWorkspace.refresh')}
              </button>
              <div className={styles.addSplit} role="group" aria-label={t('evaluation.datasetParity.items')}>
                <button type="button" className={styles.addSplitSecondary} disabled={!canChange} onClick={() => setEditor({ type: 'import' })}>
                  <Upload size={15} aria-hidden />{t('evaluation.datasetParity.batchImport')}
                </button>
                <button type="button" className={styles.addSplitPrimary} disabled={!canChange}
                  onClick={() => setEditor({ type: 'case', item: newDatasetCase(), editing: false })}>
                  <Plus size={15} aria-hidden />{t('evaluation.datasetParity.addCase')}
                </button>
              </div>
            </div>}
          </div>

          {tab === 'fault-modes' ? <FaultModeGuide modes={faultCatalog ?? []} cases={content.cases} error={faultError} loading={!faultCatalog} /> :
            harbor ? <HarborTaskTable cases={dataset.cases} caseId={caseId} /> :
            benchmark ? <div className="p-4"><BenchmarkCases dataset={dataset} caseId={caseId} /></div> : <>
              {showDraft && draft && !readOnly && dataset.cases.filter(item => !draftIds.has(item.id)).map(item =>
                <span key={item.id} className="m-2 inline-flex gap-2 rounded border border-border px-2 py-1 text-xs">
                  {t('evaluation.datasetParity.removedInDraft', { input: item.input.slice(0, 40) })}
                  <button type="button" className="text-primary" disabled={!canChange} onClick={() => revert(item.id)}>{t('evaluation.datasetParity.restoreCase')}</button>
                </span>)}
              <div className={styles.tableScroll}>
                <table className={`${styles.dataTable} ${styles.itemsTable} ${draft ? styles.itemsTableDraft : ''}`}>
                  <thead><tr><th>ID</th>{!reliability && <th>{t('evaluation.datasetWorkspace.type')}</th>}
                    {allFields.map(field => <th key={field.key}>{field.key === 'should_trigger' ? t('evaluation.flow.should_trigger') : field.label}</th>)}<th>{t('common.action')}</th>
                  </tr></thead>
                  <tbody>{content.cases.length === 0 ? <tr><td colSpan={allFields.length + (reliability ? 2 : 3)} className={styles.emptyCell}>
                    {t('evaluation.datasetParity.emptyItems')}
                  </td></tr> : content.cases.map(item => {
                    const changed = showDraft && !readOnly && draft && JSON.stringify(item) !== JSON.stringify(publishedById.get(item.id));
                    return <tr key={item.id} id={'case-' + item.id} className={caseId === item.id ? styles.caseHighlight : undefined}>
                      <td title={item.id}><span className={styles.idTag}>{item.id.slice(0, 10)}</span></td>
                      {!reliability && <td>{t(Array.isArray(item.values.turns) && item.values.turns.length > 1 ? 'evaluation.datasetParity.multiturn' : 'evaluation.datasetParity.singleTurn')}</td>}
                      {allFields.map(field => {
                        let value = columnValue(item, field);
                        if (field.key === 'should_trigger' && typeof item.values.should_trigger === 'boolean') {
                          value = t(item.values.should_trigger ? 'evaluation.triggerEvaluation.shouldTrigger' : 'evaluation.triggerEvaluation.shouldNotTrigger');
                        }
                        if (field.key === 'fault_injection_type') {
                          const mode = faultCatalog?.find(entry => entry.id === value);
                          if (mode) value = locale === 'en' ? mode.nameEn ?? mode.name : mode.name;
                        }
                        const isTrajectoryField = ['trace', 'trajectory'].includes(field.key.trim().toLocaleLowerCase());
                        const max = field.type === 'json' ? 40 : 80;
                        return <TooltipCell key={field.key} shortText={value ? value.slice(0, max) + (value.length > max ? '…' : '') : '—'}
                          fullText={value}
                          tdStyle={{
                            maxWidth: field.type === 'json' ? 220 : 260,
                            ...(field.type === 'json' ? { fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 12 } : {}),
                            ...(field.type === 'number' ? { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } : {}),
                            ...(isTrajectoryField && canChange ? { cursor: 'pointer', color: 'var(--primary)' } : {}),
                          }}
                          onClick={isTrajectoryField && canChange ? () => editItem(item) : undefined} />;
                      })}
                      <td><div className={styles.rowActions}>
                        <button type="button" className={styles.linkBtn} disabled={!canChange}
                          onClick={() => editItem(item)}>{t('common.edit')}</button>
                        <button type="button" className={styles.linkBtnDanger} disabled={!canChange} onClick={() => {
                          if (window.confirm(t('evaluation.datasetParity.confirmRemoveCase', { id: item.id }))) stage(content.fields, content.cases.filter(entry => entry.id !== item.id));
                        }}>{t('common.delete')}</button>
                        {changed && showDraft && !readOnly && <button type="button" className={styles.linkBtn} disabled={!canChange}
                          onClick={() => revert(item.id)}>{t('evaluation.datasetParity.revertCase')}</button>}
                      </div></td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            </>}
        </div>
      </main>
    </div>

    {editor?.type === 'definition' && <DatasetDefinitionDialog projectId={projectId} existing={dataset} onClose={() => setEditor(undefined)}
      onSaved={saved => { setHead({ ...saved, revisions: [saved.revision, ...(head?.revisions ?? [dataset.revision])] }); setDataset(saved); setEditor(undefined); }} />}
    {editor?.type === 'field' && <FieldEditor existing={allFields} busy={busy} error={error} onClose={() => setEditor(undefined)}
      onSave={field => {
        if (draft) return;
        void mutate(async signal => {
          const base = dataset.itemsView ? await api.get(projectId, id, dataset.revision, signal) : dataset;
          const data = editableDataset({ ...base, fields: [...content.fields, field] });
          const saved = await api.replace(projectId, id, dataset.revision, data, requestUuid(), signal);
          if (!signal.aborted) { setDataset(saved); setHead({ ...saved, revisions: [saved.revision, ...(head?.revisions ?? [dataset.revision])] }); setEditor(undefined); }
        });
      }} />}
    {editor?.type === 'case' && dataset.datasetKind !== 'benchmark' &&
      <CaseEditor key={editor.item.id} kind={dataset.datasetKind} generated={dataset.generationSource === 'trace'} fields={content.fields} modes={faultCatalog ?? []}
        row={editor.item} editing={editor.editing} busy={busy} error={error} onClose={() => setEditor(undefined)}
        onSave={row => stage(Array.isArray(row.values.turns) ? uploadedDatasetFields([row], content.fields) : content.fields, editor.editing ? content.cases.map(item => item.id === row.id ? row : item) : [...content.cases, row])} />}
    {editor?.type === 'import' && <BatchCaseImport generated={dataset.generationSource === 'trace'} kind={dataset.datasetKind === 'benchmark' ? undefined : dataset.datasetKind} busy={busy} error={error} onClose={() => setEditor(undefined)} onImport={result => {
      stage(uploadedDatasetFields(result.cases, content.fields), [...content.cases, ...result.cases]);
      if (result.skipped) setNotice(t('evaluation.datasetParity.skippedImport', { count: result.skipped }));
    }} />}
  </>;
}

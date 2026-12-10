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

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ClipboardList, Pencil, PlayCircle, Sparkles, Trash2 } from 'lucide-react';
import { createEvaluationClient, type DatasetDraft, type DatasetSummary, type DatasetVersion } from '@/lib/api/evaluation';
import { createDatasetGenerationApi, type GenerationConfig } from '@/lib/api/dataset-generation';
import { requestUuid } from '@/lib/client/request-uuid';
import { errorMessage } from '@/lib/errors/api-request';
import { getUiErrorMessage } from '@/i18n/client-message';
import { parseDatasetCases, uploadedDatasetFields } from '@/lib/dataset-presentation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { DatasetDefinitionDialog } from './DatasetDefinitionDialog';
import { DatasetGeneration } from './DatasetGeneration';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';

const api = createEvaluationClient();
const generationApi = createDatasetGenerationApi();
const DATASETS_PER_PAGE = 12;

export function kindLabel(t: Translate, kind: DatasetSummary['datasetKind']): string {
  switch (kind) {
    case 'ideal_output': return t('evaluation.datasetParity.idealOutput');
    case 'trajectory': return t('evaluation.datasetWorkspace.trajectory');
    case 'reliability': return t('evaluation.datasetWorkspace.reliability');
    case 'benchmark': return 'Benchmark';
  }
}

export function canEditMetadata(dataset: DatasetSummary) {
  return dataset.datasetKind !== 'benchmark' && (!dataset.readOnly || dataset.generationSource === 'trace');
}

function datasetColumns(kind: DatasetSummary['datasetKind']) {
  if (kind === 'benchmark') return [];
  const columns = ['input', 'reference_output'];
  if (kind === 'trajectory') columns.push('trajectory');
  if (kind === 'reliability') columns.push('fault_injection_type');
  return columns;
}

function truncateText(text: string, max: number) {
  const t = (text || '').trim();
  if (!t) return '—';
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

const datasetActionBaseStyle: CSSProperties = {
  minHeight: 28,
  padding: '0 10px',
  borderRadius: 7,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  fontSize: 12,
  fontWeight: 500,
  lineHeight: 1,
  cursor: 'pointer',
  transition: 'background 0.12s ease, border-color 0.12s ease, color 0.12s ease, box-shadow 0.12s ease',
};

const datasetActionGhostStyle: CSSProperties = {
  ...datasetActionBaseStyle,
  border: '1px solid var(--border)',
  background: 'var(--card-bg)',
  color: 'var(--foreground-secondary)',
};

const datasetActionDangerStyle: CSSProperties = {
  ...datasetActionBaseStyle,
  border: '1px solid var(--error-subtle-border)',
  background: 'var(--error-subtle)',
  color: 'var(--error)',
};

const datasetActionPrimaryStyle: CSSProperties = {
  ...datasetActionBaseStyle,
  border: '1px solid var(--primary)',
  background: 'var(--primary)',
  color: 'var(--primary-foreground)',
  boxShadow: '0 2px 8px rgba(79, 70, 229, 0.16)',
};

function IconPlus({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M9 4v10M4 9h10"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconChevronDown({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M4 6l4 4 4-4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconUpload({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M9 12.5V4.5M6 7l3-2.5 3 2.5M4 14.5h10"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function DatasetCatalog({ projectId, createOnOpen = false }: { projectId: string; createOnOpen?: boolean }) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [kindFilter, setKindFilter] = useState<'all' | DatasetSummary['datasetKind']>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState<{ dataset?: DatasetVersion; draft?: DatasetDraft } | null>(createOnOpen ? {} : null);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const createMenuRef = useRef<HTMLDivElement>(null);
  const listTopRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const jsonlInputRef = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController>(undefined);
  const [importingJsonl, setImportingJsonl] = useState(false);
  const jsonlAttempt = useRef<{ fingerprint: string; key: string }>(undefined);
  const [tableActionError, setTableActionError] = useState('');
  const [traceFlow, setTraceFlow] = useState<{ initialId?: string; initialName?: string; initialConfig?: GenerationConfig } | null>(null);
  const [deletingId, setDeletingId] = useState<string>();
  const operations = useRef(new AbortController());

  const loadDatasets = useCallback(async (options?: { isRefresh?: boolean }) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (options?.isRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const items: DatasetSummary[] = [];
      let cursor: string | undefined;
      do {
        const result = await api.list(projectId, cursor, controller.signal);
        items.push(...result.items);
        cursor = result.nextCursor;
      } while (cursor && !controller.signal.aborted);
      if (!controller.signal.aborted) setDatasets(items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)));
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    } finally {
      if (request.current === controller) request.current = undefined;
      if (!controller.signal.aborted) { setLoading(false); setRefreshing(false); }
    }
  }, [projectId]);

  useEffect(() => {
    const controller = new AbortController();
    operations.current = controller;
    void loadDatasets();
    return () => { request.current?.abort(); controller.abort(); };
  }, [loadDatasets]);
  const generating = datasets.some(item => item.generationStatus === 'generating');
  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(() => { if (!request.current) void loadDatasets({ isRefresh: true }); }, 2000);
    return () => clearInterval(timer);
  }, [generating, loadDatasets]);

  useEffect(() => {
    if (!createMenuOpen) return;
    const outside = (event: globalThis.MouseEvent) => {
      if (!createMenuRef.current?.contains(event.target as Node)) setCreateMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setCreateMenuOpen(false); };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [createMenuOpen]);

  const filteredDatasets = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase(localeTag);
    return datasets.filter(dataset => (kindFilter === 'all' || dataset.datasetKind === kindFilter)
      && (!query || [dataset.name, dataset.description, dataset.targetAgent].some(value => value.toLocaleLowerCase(localeTag).includes(query))));
  }, [datasets, searchQuery, kindFilter, localeTag]);
  const pageCount = Math.max(1, Math.ceil(filteredDatasets.length / DATASETS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pageDatasets = filteredDatasets.slice((currentPage - 1) * DATASETS_PER_PAGE, currentPage * DATASETS_PER_PAGE);
  const goToPage = (nextPage: number) => {
    setPage(nextPage);
    listTopRef.current?.scrollIntoView({ block: 'start' });
  };

  async function openEditorForDataset(item: DatasetSummary) {
    if (item.generationStatus === 'failed') { setTraceFlow({ initialId: item.id, initialName: item.name }); return; }
    if (!canEditMetadata(item)) return;
    setTableActionError('');
    try {
      const dataset = await api.get(projectId, item.id, undefined, operations.current.signal);
      if (!operations.current.signal.aborted) setEditor({ dataset });
    } catch (failure) {
      if (!operations.current.signal.aborted) setTableActionError(errorMessage(failure));
    }
  }

  function openCreate() { setEditor({}); }
  function openImport() {
    setTableActionError('');
    fileInputRef.current?.click();
    setCreateMenuOpen(false);
  }

  async function handleFileChosen(file: File | null) {
    if (!file) return;
    setTableActionError('');
    try {
      const result = parseDatasetCases(await file.text(), file.name);
      if (!result.cases.length) {
        setTableActionError(t('evaluation.datasetParity.invalidImport') + ' · WEB_DATASET_IMPORT_EMPTY');
        return;
      }
      if (result.skipped) setTableActionError(t('evaluation.datasetParity.skippedImport', { count: result.skipped }));
      const datasetKind = result.cases.some(item => item.trajectory) ? 'trajectory' : 'ideal_output';
      setEditor({ draft: {
        name: file.name.replace(/\.[^.]+$/, '').trim().slice(0, 50) || t('evaluation.datasetParity.importedDataset'),
        datasetKind, fields: uploadedDatasetFields(result.cases), cases: result.cases,
      } });
    } catch (failure) {
      setTableActionError(getUiErrorMessage(failure) ?? t('evaluation.datasetParity.invalidImport') + ' · WEB_DATASET_IMPORT_INVALID');
    }
  }

  async function importJsonlDataset(file: File | null) {
    if (!file || importingJsonl) return;
    setImportingJsonl(true);
    setTableActionError('');
    const fingerprint = JSON.stringify([file.name, file.size, file.lastModified]);
    if (jsonlAttempt.current?.fingerprint !== fingerprint) jsonlAttempt.current = { fingerprint, key: requestUuid() };
    try {
      const dataset = await api.importDataset(projectId, file, jsonlAttempt.current.key, operations.current.signal);
      jsonlAttempt.current = undefined;
      if (!operations.current.signal.aborted) router.push('/dataset/' + encodeURIComponent(dataset.id));
    } catch (failure) {
      if (!operations.current.signal.aborted) setTableActionError(errorMessage(failure));
    } finally { setImportingJsonl(false); }
  }

  async function handleDeleteDataset(item: DatasetSummary) {
    if (deletingId || !window.confirm(t('evaluation.datasetGeneration.deleteDataset', { name: item.name }))) return;
    const signal = operations.current.signal;
    setDeletingId(item.id);
    setTableActionError('');
    try {
      let deletion = await generationApi.deleteDataset(projectId, item.id, signal);
      while (!signal.aborted && deletion?.status === 'deleting') {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (signal.aborted) return;
        deletion = await generationApi.deletion(projectId, deletion.deletionId, signal);
      }
      if (deletion?.status === 'cleanup_failed') {
        setTableActionError([deletion.error?.message, deletion.error?.code ?? 'DATASET_CLEANUP_FAILED', deletion.error?.errorId].filter(Boolean).join(' · '));
      }
      if (!signal.aborted) { setPage(1); await loadDatasets({ isRefresh: true }); }
    } catch (failure) {
      if (!signal.aborted) setTableActionError(errorMessage(failure));
    } finally { if (!signal.aborted) setDeletingId(undefined); }
  }

  const closeGeneration = useCallback(() => {
    setTraceFlow(null);
    void loadDatasets({ isRefresh: true });
  }, [loadDatasets]);

  function closeEditor() {
    setEditor(null);
    if (createOnOpen) router.replace('/dataset');
  }

  return <>
    <WorkspaceTopBar title={t('nav.dataset')} />
    <div style={{ padding: '18px 22px 28px', maxWidth: 1680, margin: '0 auto' }}>
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ margin: '0 0 4px', color: 'var(--foreground)', fontSize: 20, fontWeight: 600 }}>{t('evaluation.datasetWorkspace.datasets')}</h1>
        <p style={{ margin: 0, color: 'var(--foreground-muted)', fontSize: 12 }}>
          {t('evaluation.datasetParity.catalogHint')}
        </p>
      </div>

      {tableActionError || error ? (
        <div
          role="alert"
          style={{
            marginBottom: 12,
            padding: 10,
            borderRadius: 8,
            border: '1px solid var(--error-subtle-border)',
            background: 'var(--error-subtle)',
            color: 'var(--error)',
            fontSize: 13,
          }}
        >
          {tableActionError || error}
        </div>
      ) : null}

      <div
        ref={listTopRef}
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          marginBottom: 12,
        }}
      >
        <input
          type="search"
          value={searchQuery}
          onChange={e => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          placeholder={t('evaluation.datasetParity.searchPlaceholder')}
          aria-label={t('evaluation.datasetParity.searchDatasets')}
          style={{
            flex: '1 1 220px',
            minWidth: 180,
            maxWidth: 320,
            height: 30,
            borderRadius: 7,
            border: '1px solid var(--input-border)',
            background: 'var(--input-bg)',
            color: 'var(--foreground)',
            padding: '0 12px',
            fontSize: 13,
          }}
        />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {([
            ['all', t('common.all')],
            ['ideal_output', kindLabel(t, 'ideal_output')],
            ['trajectory', kindLabel(t, 'trajectory')],
            ['reliability', kindLabel(t, 'reliability')],
            ['benchmark', kindLabel(t, 'benchmark')],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={kindFilter === key}
              type="button"
              className="ai-btn-s"
              onClick={() => {
                setKindFilter(key);
                setPage(1);
              }}
              style={{
                opacity: kindFilter === key ? 1 : 0.7,
                borderColor: kindFilter === key ? 'var(--primary)' : undefined,
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ flex: '1 1 auto' }} />
        <button
          type="button"
          className="ai-btn-s"
          onClick={() => {
            setPage(1);
            void loadDatasets({ isRefresh: true });
          }}
          disabled={refreshing}
          title={t('evaluation.datasetParity.refreshList', { count: datasets.length })}
        >
          {refreshing ? t('common.loading') : t('evaluation.datasetWorkspace.refresh')}
        </button>
        <div ref={createMenuRef} style={{ position: 'relative', display: 'inline-flex' }}>
          <div className="ai-dataset-create-split">
            <button
              type="button"
              className="ai-dataset-create-split__main"
              onClick={() => setCreateMenuOpen(v => !v)}
              disabled={importingJsonl}
              aria-expanded={createMenuOpen}
              aria-haspopup="menu"
            >
              <IconPlus size={13} />
              {importingJsonl ? t('evaluation.datasetWorkspace.importing') : t('evaluation.datasetWorkspace.createDataset')}
            </button>
            <button
              type="button"
              className="ai-dataset-create-split__chev"
              onClick={() => setCreateMenuOpen(v => !v)}
              disabled={importingJsonl}
              aria-label={t('evaluation.datasetParity.createMenu')}
            >
              <IconChevronDown size={10} />
            </button>
          </div>
          {createMenuOpen && (
            <div className="ai-dataset-menu" role="menu" style={{ position: 'absolute', top: '100%', right: 0, marginTop: 8 }}>
              <button
                type="button"
                role="menuitem"
                className="ai-dataset-menu-item"
                onClick={() => {
                  setCreateMenuOpen(false);
                  openCreate();
                }}
              >
                <span className="ai-dataset-menu-item__icon">
                  <IconPlus size={14} />
                </span>
                {t('evaluation.datasetWorkspace.createDataset')}
              </button>
              <button type="button" role="menuitem" className="ai-dataset-menu-item" onClick={() => { setCreateMenuOpen(false); setTraceFlow({}); }}>
                <span className="ai-dataset-menu-item__icon">
                  <Sparkles size={14} aria-hidden="true" />
                </span>
                {t('evaluation.datasetWorkspace.generateFromTraces')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="ai-dataset-menu-item"
                onClick={openImport}
                title={t('evaluation.datasetParity.importFileTitle')}
              >
                <span className="ai-dataset-menu-item__icon">
                  <IconUpload size={14} />
                </span>
                {t('evaluation.datasetParity.importFile')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="ai-dataset-menu-item"
                onClick={() => {
                  setTableActionError('');
                  jsonlInputRef.current?.click();
                  setCreateMenuOpen(false);
                }}
              >
                <span className="ai-dataset-menu-item__icon">
                  <IconUpload size={14} />
                </span>
                {t('evaluation.datasetWorkspace.importMultiTurnDatasetJsonl')}
              </button>
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.csv,application/json,text/csv"
            style={{ display: 'none' }}
            onChange={e => {
              const f = e.target.files?.[0] ?? null;
              void handleFileChosen(f);
              e.target.value = '';
            }}
          />
          <input
            ref={jsonlInputRef}
            type="file"
            accept=".jsonl,application/x-ndjson"
            aria-label={t('evaluation.datasetWorkspace.importMultiTurnDatasetJsonl')}
            style={{ display: 'none' }}
            onChange={e => {
              void importJsonlDataset(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {loading ? <p role="status" className="text-sm text-foreground-muted">{t('evaluation.datasetWorkspace.loadingDatasets')}</p> : error ? null : datasets.length === 0 ? (
        <div
          className="ai-card"
          style={{
            padding: 48,
            textAlign: 'center',
            color: 'var(--foreground-muted)',
            border: '1px solid var(--border)',
          }}
        >
          {t('evaluation.datasetParity.emptyCatalog')}
        </div>
      ) : filteredDatasets.length === 0 ? (
        <div
          className="ai-card"
          style={{
            padding: 48,
            textAlign: 'center',
            color: 'var(--foreground-muted)',
            border: '1px solid var(--border)',
          }}
        >
          {t('evaluation.datasetParity.noMatches')}
        </div>
      ) : (
        <>
        <div className="grid grid-cols-1 gap-[14px] md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {pageDatasets.map(item => {
            const published = item.generationSource === 'trace' ? item.generationStatus === 'published' : item.caseCount > 0;
            const status = { label: t(published ? 'evaluation.datasetParity.published' : item.generationStatus === 'failed' ? 'evaluation.datasetParity.failed' :
              item.generationStatus === 'generating' ? 'evaluation.datasetParity.generating' : 'evaluation.datasetParity.iterating'),
              tone: published ? 'published' : 'iterating' };
            const badgeBg =
              status.tone === 'published'
                ? 'var(--success-subtle)'
                : 'var(--warning-subtle)';
            const badgeColor = status.tone === 'published' ? 'var(--success)' : 'var(--warning)';
            const evalHint =
              t(published ? 'evaluation.datasetParity.pendingSync' : 'evaluation.datasetParity.pendingEvaluation');
            const openDataset = () => { if (deletingId === item.id) return; if (item.generationSource === 'trace' && item.generationStatus !== 'published') setTraceFlow({ initialId: item.id, initialName: item.name }); else router.push(`/dataset/${encodeURIComponent(item.id)}`); };
            const stopActionPropagation = (event: MouseEvent<HTMLButtonElement>) => {
              event.stopPropagation();
            };

            return (
              <div
                key={item.id}
                className="ai-card ai-dataset-card"
                role="link"
                tabIndex={0}
                aria-label={t('evaluation.datasetParity.viewDataset', { name: item.name })}
                onClick={openDataset}
                onKeyDown={event => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    openDataset();
                  }
                }}
                style={{
                  padding: 0,
                  border: '2px solid var(--primary-subtle-border)',
                  borderRadius: 12,
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                  background: 'var(--card-bg, var(--background))',
                  cursor: 'pointer',
                }}
              >
                <div
                  style={{
                    padding: '14px 16px 10px',
                    borderBottom: '1px solid var(--border)',
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <h2
                      style={{
                        margin: 0,
                        fontSize: 15,
                        fontWeight: 600,
                        color: 'var(--foreground)',
                        lineHeight: 1.35,
                      }}
                      title={item.name}
                    >
                      {truncateText(item.name, 42)}
                    </h2>
                    <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      <span style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, background: item.datasetKind === 'reliability' || item.datasetKind === 'benchmark' ? 'color-mix(in srgb, var(--primary) 12%, transparent)' : 'var(--background-secondary)', color: 'var(--foreground-muted)', border: '1px solid var(--border)' }}>
                        {kindLabel(t, item.datasetKind)}{item.datasetKind === 'benchmark' && item.benchmark?.status === 'archived' ? ' · ' + t('evaluation.datasetParity.archived') : ''}
                      </span>
                      {datasetColumns(item.datasetKind).map(field => (
                        <span
                          key={field}
                          style={{
                            fontSize: 10,
                            padding: '2px 6px',
                            borderRadius: 4,
                            background: 'var(--background-secondary)',
                            color: 'var(--foreground-muted)',
                            border: '1px solid var(--border)',
                          }}
                        >
                          {field}
                        </span>
                      ))}
                      {(item.tags || []).slice(0, 3).map(tag => (
                        <span
                          key={tag}
                          style={{
                            fontSize: 10,
                            padding: '2px 6px',
                            borderRadius: 4,
                            background: 'var(--background-tertiary, var(--background-secondary))',
                            color: 'var(--foreground-muted)',
                            border: '1px dashed var(--border)',
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '4px 10px',
                      borderRadius: 999,
                      background: badgeBg,
                      color: badgeColor,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {status.label}
                  </span>
                </div>

                <div style={{ padding: '12px 16px', flex: 1, fontSize: 12.5, color: 'var(--foreground-secondary)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
                    <span style={{ color: 'var(--foreground-muted)' }}>
                      {t(item.datasetKind === 'benchmark' ? 'evaluation.datasetParity.benchmarkCase' : 'evaluation.datasetWorkspace.caseList')}: <strong style={{ color: 'var(--foreground)' }}>{item.caseCount}</strong>
                    </span>
                    <span style={{ color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>{evalHint}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--foreground-muted)' }}>
                      {t('evaluation.datasetParity.latestPassRate')}: <strong style={{ color: 'var(--foreground)' }}>—</strong>
                      <span style={{ fontSize: 11, marginLeft: 6, opacity: 0.85 }}>{t('evaluation.datasetParity.passRateHint')}</span>
                    </span>
                    <span style={{ color: 'var(--foreground-muted)', whiteSpace: 'nowrap' }}>
                      {t('evaluation.datasetParity.updatedAt', { date: new Date(item.updatedAt).toLocaleDateString(localeTag) })}
                    </span>
                  </div>
                  {item.description?.trim() ? (
                    <p
                      style={{
                        margin: '10px 0 0',
                        fontSize: 11.5,
                        color: 'var(--foreground-muted)',
                        lineHeight: 1.45,
                      }}
                    >
                      {truncateText(item.description, 120)}
                    </p>
                  ) : null}
                </div>

                <div
                  style={{
                    padding: '10px 14px 14px',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '8px 10px',
                    borderTop: '1px solid var(--border)',
                    background: 'var(--background-secondary)',
                  }}
                >
                  <button
                    type="button"
                    className="ai-dataset-action ai-dataset-action--ghost"
                    style={datasetActionGhostStyle}
                    onClick={event => {
                      stopActionPropagation(event);
                      openEditorForDataset(item);
                    }}
                    disabled={deletingId === item.id || item.generationStatus === 'generating' || !canEditMetadata(item)}
                    title={t(canEditMetadata(item) ? 'evaluation.datasetParity.editInfo' : 'evaluation.datasetParity.readOnly')}
                  >
                    <Pencil size={14} aria-hidden />
                    {t('evaluation.datasetParity.editInfo')}
                  </button>
                  {!item.readOnly && item.datasetKind !== 'benchmark' && (
                  <button
                    type="button"
                    className="ai-dataset-action ai-dataset-action--danger"
                    style={datasetActionDangerStyle}
                    onClick={event => {
                      stopActionPropagation(event);
                      void handleDeleteDataset(item);
                    }}
                    title={t('evaluation.datasetGeneration.deleteDataset2')} disabled={deletingId === item.id}
                  >
                    <Trash2 size={14} aria-hidden />
                    {deletingId === item.id ? t('evaluation.datasetGeneration.cleaningUpDataset') : t('common.delete')}
                  </button>
                  )}
                  <div style={{ flex: 1, minWidth: 8 }} />
                  <button
                    type="button"
                    className="ai-dataset-action ai-dataset-action--primary"
                    style={datasetActionPrimaryStyle}
                    disabled={deletingId === item.id || (item.generationSource === 'trace' && (item.generationStatus !== 'published' || !item.caseCount))}
                    onClick={event => {
                      stopActionPropagation(event);
                      if (item.generationSource === 'trace' || item.datasetKind === 'trajectory' || item.datasetKind === 'reliability' || item.datasetKind === 'benchmark') {
                        router.push('/experiments/new?' + new URLSearchParams({ datasetId: item.id, revision: item.revision }));
                      } else {
                        router.push('/metrics');
                      }
                    }}
                    title={
                      item.datasetKind === 'trajectory' || item.datasetKind === 'reliability' || item.datasetKind === 'benchmark'
                        ? t('evaluation.datasetParity.evaluateWizard')
                        : t('evaluation.datasetParity.evaluateCatalog')
                    }
                  >
                    {item.datasetKind === 'trajectory' || item.datasetKind === 'reliability' || item.datasetKind === 'benchmark' ? (
                      <PlayCircle size={14} aria-hidden />
                    ) : (
                      <ClipboardList size={14} aria-hidden />
                    )}
                    {t('evaluation.datasetParity.evaluate')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        <nav aria-label={t('evaluation.datasetParity.pagination')} style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 16, color: 'var(--foreground-muted)', fontSize: 12 }}>
          <span>{t('evaluation.datasetParity.resultRange', { first: (currentPage - 1) * DATASETS_PER_PAGE + 1, last: Math.min(currentPage * DATASETS_PER_PAGE, filteredDatasets.length), total: filteredDatasets.length })}</span>
          <button type="button" className="ai-btn-s" disabled={currentPage === 1} style={{ opacity: currentPage === 1 ? 0.45 : 1, cursor: currentPage === 1 ? 'not-allowed' : 'pointer' }} onClick={() => goToPage(currentPage - 1)}>{t('evaluation.datasetParity.previousPage')}</button>
          <span aria-live="polite">{currentPage} / {pageCount}</span>
          <button type="button" className="ai-btn-s" disabled={currentPage === pageCount} style={{ opacity: currentPage === pageCount ? 0.45 : 1, cursor: currentPage === pageCount ? 'not-allowed' : 'pointer' }} onClick={() => goToPage(currentPage + 1)}>{t('evaluation.datasetWorkspace.nextPage')}</button>
        </nav>
        </>
      )}

      {traceFlow && <DatasetGeneration projectId={projectId} {...traceFlow} onClose={closeGeneration} />}
      {editor && <DatasetDefinitionDialog projectId={projectId} existing={editor.dataset} imported={editor.draft} onClose={closeEditor} onSaved={saved => {
        setEditor(null);
        if (!editor.dataset) router.push('/dataset/' + encodeURIComponent(saved.id));
        else void loadDatasets({ isRefresh: true });
      }} />}
    </div>
  </>;
}

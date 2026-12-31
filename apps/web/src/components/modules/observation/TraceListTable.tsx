'use client';

import Link from 'next/link';
import { Check, Columns3, Copy, Database, Layers, RotateCcw, Users } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { ColumnResize } from '@/components/shared/ui/ColumnResize';
import { StatusBadge, type StatusKind } from '@/components/shared/feedback/StatusBadge';
import { PageContent } from '@/components/shared/layout/PageContainer';
import { traceAgentLabel, traceListSelectionId, traceProductSourceLabel, type ExecutionTag, type TraceRun } from '@/lib/api/modules/observation/trace-operations';
import type { TraceTag } from '@/lib/api/modules/observation/version-management';
import { TraceListTagCell } from './TraceListTagCell';
import { TraceFrameworkTag, TraceSystemTag } from './TraceSystemTag';
import { useI18n } from '@/i18n/provider';
import { cn } from '@/lib/shared/utils';
import { copyTraceText } from '@/lib/shared/client/trace-copy';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';

const columns = {
  traceId: { label: 'TraceId', width: 130, min: 90 },
  user: { label: 'User', width: 180, min: 100 },
  task: { label: 'Task', width: 280, min: 280 },
  agent: { label: 'Agent', width: 170, min: 100, sort: 'agent' },
  ip: { label: 'Ip', width: 160, min: 120, hidden: true },
  status: { label: 'Status', width: 110, min: 80, sort: 'status' },
  anomaly: { label: 'Anomaly', width: 110, min: 80 },
  userTags: { label: 'UserTags', width: 220, min: 150 },
  systemTags: { label: 'SystemTags', width: 220, min: 140, hidden: true },
  tokens: { label: 'Tokens', width: 110, min: 70, sort: 'tokens' },
  time: { label: 'Time', width: 176, min: 160, sort: 'timestamp' },
  actions: { label: 'Actions', width: 56, min: 52 },
} as const;

type Column = keyof typeof columns;
type Sort = Extract<(typeof columns)[Column], { sort: string }>['sort'];
type Visibility = Partial<Record<Column, boolean>>;
type Widths = Partial<Record<Column, number>>;
const tableOrder = Object.keys(columns) as Column[];
const settingsOrder: Column[] = ['traceId', 'user', 'agent', 'ip', 'status', 'anomaly', 'userTags', 'systemTags', 'task', 'tokens', 'time', 'actions'];
const visibilityKey = 'trace.columnVisibility.v2';
const widthKey = 'trace.columnWidths.v1';

function isVisible(column: Column, preferences: Visibility) {
  return preferences[column] ?? !('hidden' in columns[column]);
}

function clampWidth(column: Column, width: number) {
  return Math.max(columns[column].min, Math.min(column === 'task' ? 1600 : 640, Math.round(width)));
}

function storedSetting(key: string): Record<string, unknown> {
  try {
    const settings = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) return settings;
  } catch {}
  return {};
}

function saveSetting(key: string, value: Record<string, unknown>) {
  try {
    if (Object.keys(value).length) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {}
}

function useTraceColumns() {
  const [visibility, setVisibility] = useState<Visibility>({});
  const [widths, setWidths] = useState<Widths>({});
  const [tableWidth, setTableWidth] = useState<number>();
  useEffect(() => {
    const visible = storedSetting(visibilityKey);
    // Discard the old three-button width without resetting the other columns.
    const { actions: legacyActions, diagnose, ...sizes } = storedSetting(widthKey);
    setVisibility(Object.fromEntries(tableOrder.flatMap(key => typeof visible[key] === 'boolean' ? [[key, visible[key]]] : [])));
    setWidths(Object.fromEntries(tableOrder.flatMap(key => {
      const value = key === 'actions' ? diagnose : sizes[key] ?? (key === 'systemTags' ? sizes.tags : undefined);
      return typeof value === 'number' && Number.isFinite(value) ? [[key, clampWidth(key, value)]] : [];
    })));
    if (typeof sizes.tableWidth === 'number' && Number.isFinite(sizes.tableWidth)) {
      const removed = typeof legacyActions === 'number' ? Math.max(0, legacyActions - columns.actions.width) : 0;
      setTableWidth(Math.max(0, Math.round(sizes.tableWidth - removed)));
    }
  }, []);
  return {
    visibility, widths, tableWidth,
    show(column: Column, visible: boolean) {
      const next = { ...visibility, [column]: visible };
      setVisibility(next);
      saveSetting(visibilityKey, next);
    },
    resize(column: Column, width: number, nextTableWidth?: number) {
      const next = { ...widths, [column]: clampWidth(column, width) };
      const measuredWidth = nextTableWidth === undefined ? tableWidth : Math.max(0, Math.round(nextTableWidth));
      setWidths(next);
      setTableWidth(measuredWidth);
      const { actions, ...otherWidths } = next;
      saveSetting(widthKey, { ...otherWidths, diagnose: actions, ...(measuredWidth !== undefined && { tableWidth: measuredWidth }) });
    },
    reset() {
      setVisibility({});
      setWidths({});
      setTableWidth(undefined);
      saveSetting(visibilityKey, {});
      saveSetting(widthKey, {});
    },
  };
}

function SelectionCheckbox({ checked, partial = false, label, onChange }: {
  checked: boolean; partial?: boolean; label: string; onChange(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (input.current) input.current.indeterminate = partial; }, [partial]);
  return <input ref={input} type="checkbox" checked={checked} aria-label={label} onChange={onChange}
    className="size-4 cursor-pointer align-middle accent-primary" />;
}

const interactive = (target: EventTarget | null) => target instanceof Element &&
  Boolean(target.closest('a, button, input, select, textarea, summary, label, [role="button"]'));

export function TraceListTable({ projectId, items, loading, total, selection, showTraceUser, listError, empty, sort, direction, hrefFor, onOpen, diagnosisHref,
  onSort, onToggle, onTogglePage, onClear, onBackflow, availableTags, onTagsChanged, onTagCreated }: {
  projectId: string;
  items: readonly TraceRun[];
  loading: boolean;
  total?: number;
  selection: readonly string[];
  showTraceUser: boolean;
  listError?: ReactNode;
  empty?: ReactNode;
  sort: string;
  direction: string;
  hrefFor(item: TraceRun): string;
  onOpen(href: string): void;
  diagnosisHref(item: TraceRun): string;
  onSort(key: Sort): void;
  onToggle(id: string): void;
  onTogglePage(ids: string[]): void;
  onClear(): void;
  onBackflow(): void;
  availableTags: readonly TraceTag[];
  onTagsChanged(id: string, tags: ExecutionTag[]): void;
  onTagCreated(tag: TraceTag): void;
}) {
  const { t, localeTag } = useI18n();
  const preferences = useTraceColumns();
  const columnMenu = useRef<HTMLDetailsElement>(null);
  const [menuPlacement, setMenuPlacement] = useState({ above: false, height: 256 });
  const [copyResult, setCopyResult] = useState<{ id: string; success: boolean }>();
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const menu = columnMenu.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);

  function positionColumnMenu() {
    const menu = columnMenu.current;
    if (!menu?.open) return;
    const bounds = menu.getBoundingClientRect();
    const below = window.innerHeight - bounds.bottom - 8;
    const above = below < 256 && bounds.top > below;
    setMenuPlacement({ above, height: Math.max(0, Math.min(256, above ? bounds.top - 8 : below)) });
  }

  useEffect(() => {
    window.addEventListener('resize', positionColumnMenu);
    return () => window.removeEventListener('resize', positionColumnMenu);
  }, []);

  async function copyId(id: string) {
    try {
      await copyTraceText(id);
      setCopyResult({ id, success: true });
    } catch {
      setCopyResult({ id, success: false });
    }
  }
  const allowedColumns = settingsOrder.filter(key => key !== 'user' || showTraceUser);
  const displayed = tableOrder.filter(key => allowedColumns.includes(key) && isVisible(key, preferences.visibility));
  const adjusted = preferences.tableWidth !== undefined || allowedColumns.some(key => isVisible(key, preferences.visibility) !== isVisible(key, {}) ||
    (preferences.widths[key] !== undefined && preferences.widths[key] !== columns[key].width));
  const pageIds = [...new Set(items.flatMap(item => traceListSelectionId(item) ?? []))];
  const pageSelected = pageIds.filter(id => selection.includes(id)).length;
  const allSelected = pageSelected > 0 && pageSelected === pageIds.length;
  const label = (key: Column) => t('tracePage.column' + columns[key].label);
  const minWidth = (key: Column) => key === 'actions' && localeTag === 'en' ? 84 : columns[key].min;
  const width = (key: Column) => Math.max(minWidth(key), preferences.widths[key] ?? columns[key].width);
  const tableMinWidth = 44 + displayed.reduce((sum, key) => sum + width(key), 0);
  const statusLabels: Record<string, string> = {
    running: t('tracePage.statusRunning'), success: t('tracePage.statusSuccess'), failed: t('tracePage.statusFailed'),
    timed_out: t('tracePage.statusTimedOut'), interrupted: t('observation.trace-search.interrupted'),
    unscored: t('observation.trace-search.unscored'), evaluating: t('observation.trace-search.evaluating'), passed: t('observation.trace-search.passed'),
  };

  function cell(column: Column, item: TraceRun) {
    switch (column) {
      case 'traceId': {
        const id = item.traceId ?? item.executionId;
        return <div className="flex items-center gap-1">
          <code className="min-w-0 flex-1 truncate text-xs text-foreground-secondary" title={id}>{id}</code>
          <button type="button" title={t('common.copy')} aria-label={t('tracePage.copyId', { id })}
            className="shrink-0 rounded p-0.5 text-foreground-muted hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void copyId(id)}>
            {copyResult?.id === id && copyResult.success ? <Check size={13} /> : <Copy size={13} />}
          </button>
        </div>;
      }
      case 'user': return <span className="block truncate text-foreground-secondary" title={item.traceUser}>{item.traceUser || '—'}</span>;
      case 'task': {
        const task = item.input || t('tracePage.noQuery');
        return <span className="block truncate" title={task}>{task}</span>;
      }
      case 'agent': {
        const agent = evaluationPublicText(traceAgentLabel(item, t));
        const source = traceProductSourceLabel(item.sourceKind);
        return <>
          <span className="block truncate" title={agent}>{agent}</span>
          {source && <span className="mt-0.5 block truncate text-[11px] text-foreground-muted">{source}</span>}
        </>;
      }
      case 'ip': return <span className="block truncate font-mono text-xs" title={item.observedIp}>{item.observedIp || '—'}</span>;
      case 'status': {
        const state = item.traceStatus ?? item.status;
        const kind: StatusKind = state === 'running' ? 'running' : state === 'failed' ? 'error'
          : state === 'timed_out' ? 'warning' : state === 'interrupted' ? 'cancelled'
          : state === 'success' || state === 'passed' ? 'success' : 'pending';
        return <StatusBadge status={kind} label={statusLabels[state] ?? state}
          title={state === 'timed_out' ? t('tracePage.statusTimedOutHint') : undefined} />;
      }
      case 'anomaly': {
        const anomaly = item.anomaly;
        if (!anomaly) return '—';
        const kind = anomaly === 'abnormal' ? 'error' : anomaly === 'detecting' ? 'running' : 'success';
        return <StatusBadge status={kind} label={t('tracePage.anomalyBadge.' + anomaly)} />;
      }
      case 'userTags': return item.traceId
        ? <TraceListTagCell projectId={projectId} executionId={item.executionId} tags={item.tags}
            availableTags={availableTags} onTagsChanged={onTagsChanged} onTagCreated={onTagCreated} />
        : <span className="text-xs text-foreground-muted">—</span>;
      case 'systemTags': {
        const multiAgent = new Set(item.agents?.filter(Boolean)).size > 1;
        return <div className="flex flex-wrap gap-1">
          {item.isSubagent ? <span title={item.subagentName || item.subagentType}
            className="rounded-sm border border-primary-border bg-primary-subtle px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-primary">{t('common.childAgent')}</span>
            : multiAgent && <TraceSystemTag icon={Users} accent>{t('common.multiAgent')}</TraceSystemTag>}
          {!!item.skills?.some(Boolean) && <TraceSystemTag icon={Layers} accent>Skills</TraceSystemTag>}
          <TraceFrameworkTag framework={item.framework} />
        </div>;
      }
      case 'tokens': return <span className="font-mono text-xs tabular-nums">{item.tokens?.toLocaleString(localeTag) ?? '—'}</span>;
      case 'time': return <time dateTime={item.timestamp} className="whitespace-nowrap font-mono text-xs">
        {new Date(item.timestamp).toLocaleString(localeTag)}
      </time>;
      case 'actions': return <Button asChild variant="ghost" size="sm" className="-ml-2 h-7 px-2 text-xs">
        <Link href={diagnosisHref(item)} aria-label={t('tracePage.diagnoseTrace', { id: item.executionId })}>{t('tracePage.rowDiagnose')}</Link>
      </Button>;
    }
  }

  return <>
    <div className={cn('sticky top-0 z-20 mb-2 flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-3 rounded-md bg-background',
      selection.length > 0 && 'border border-primary-border bg-primary-subtle px-3 py-1.5')}>
      {selection.length ? <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-semibold text-primary">{t('tracePage.selectedCount', { count: selection.length.toLocaleString(localeTag) })}</span>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={!pageIds.length || loading}
          onClick={() => onTogglePage(pageIds)}>{t(allSelected ? 'tracePage.deselectPage' : 'tracePage.selectPage')}</Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onClear}>{t('tracePage.clearSelection')}</Button>
      </div> : <h2 className="text-sm font-semibold">{t('tracePage.listTitle')}
        <span className="ml-2 font-normal tabular-nums text-foreground-muted">{total?.toLocaleString(localeTag) ?? '—'}</span>
      </h2>}
      <div className="flex flex-wrap items-center gap-3">
        {selection.length > 0 && <Button type="button" size="sm" className="h-7 px-2 text-xs" onClick={onBackflow}>
          <Database size={14} />{t('tracePage.addToDataset')}
        </Button>}
        {adjusted && <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={preferences.reset}>
          <RotateCcw size={13} />{t('tracePage.resetColumns')}
        </Button>}
        <details ref={columnMenu} className="relative" onToggle={positionColumnMenu} onKeyDown={event => {
          const menu = event.currentTarget;
          if (event.key !== 'Escape' || !menu.open) return;
          event.preventDefault();
          menu.open = false;
          menu.querySelector('summary')?.focus();
        }}>
          <summary className="flex h-7 cursor-pointer list-none items-center gap-1.5 rounded-md border border-input bg-background px-2 text-xs font-medium hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Columns3 size={14} />{t('tracePage.columnSettings')}
          </summary>
          <div className={cn('absolute right-0 z-30 grid w-44 gap-1 overflow-y-auto overscroll-contain rounded-md border border-border bg-card p-1.5 text-sm shadow-md',
            menuPlacement.above ? 'bottom-full mb-1' : 'top-full mt-1')}
            style={{ maxHeight: menuPlacement.height }}>
            {allowedColumns.map(key => <label key={key} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-background-secondary">
              <input type="checkbox" className="accent-primary" checked={isVisible(key, preferences.visibility)}
                onChange={event => preferences.show(key, event.target.checked)} />{label(key)}
            </label>)}
            <Button type="button" variant="ghost" size="sm" className="justify-start border-t border-border" onClick={preferences.reset}>
              <RotateCcw size={13} />{t('tracePage.resetColumns')}
            </Button>
          </div>
        </details>
        <span className="text-xs text-foreground-muted">{t('tracePage.listHint')}</span>
      </div>
    </div>
    {copyResult && <p className={copyResult.success ? 'sr-only' : 'text-xs text-error'} role={copyResult.success ? 'status' : 'alert'}>
      {copyResult.success ? t('common.copySuccess') : t('common.copyFailed') + ' · WEB_TRACE_ID_COPY_FAILED'}
    </p>}
    <PageContent className="flex flex-col">
      {listError}
      <div className="min-h-0 flex-1 overflow-auto rounded-md border border-card-border bg-card">
      {items.length > 0 ? <table className="w-full table-fixed text-sm" style={{
        minWidth: tableMinWidth,
        width: preferences.tableWidth === undefined ? undefined : `max(100%, ${Math.max(preferences.tableWidth, tableMinWidth)}px)`,
      }} aria-busy={loading}>
        <colgroup><col className="w-11" />{displayed.map(key => <col key={key}
          style={{ width: key === 'task' && preferences.widths.task === undefined ? undefined : width(key) }} />)}</colgroup>
        <thead className="sticky top-0 z-10">
          <tr className="bg-background-secondary text-left">
            <th scope="col" className="border-b border-border px-3 py-2">
              {pageIds.length > 0 && <SelectionCheckbox checked={allSelected} partial={pageSelected > 0 && !allSelected}
                label={t('tracePage.selectPageTraces')} onChange={() => onTogglePage(pageIds)} />}
            </th>
            {displayed.map(key => {
              const spec = columns[key];
              const sortKey = 'sort' in spec ? spec.sort : undefined;
              const active = sortKey === sort;
              return <th key={key} scope="col" aria-sort={sortKey ? active ? direction === 'asc' ? 'ascending' : 'descending' : 'none' : undefined}
                className={cn('relative whitespace-nowrap border-b border-border px-3 py-2 text-xs font-medium',
                  active ? 'text-primary' : 'text-foreground-muted')}>
                {sortKey ? <button type="button" className="inline-flex select-none items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onSort(sortKey)}>
                  {label(key)}
                  <svg aria-hidden="true" viewBox="0 0 12 16" className="h-4 w-3 shrink-0" fill="none" stroke="currentColor"
                    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m3 6 3-3 3 3" className={active && direction === 'asc' ? 'text-primary' : 'text-foreground-muted opacity-40'} />
                    <path d="m3 10 3 3 3-3" className={active && direction === 'desc' ? 'text-primary' : 'text-foreground-muted opacity-40'} />
                  </svg>
                </button> : label(key)}
                <ColumnResize label={t('tracePage.resizeColumn', { name: label(key) })} width={width(key)} min={minWidth(key)}
                  max={key === 'task' ? 1600 : 640} onResize={(value, tableWidth) => preferences.resize(key, value, tableWidth)} />
              </th>;
            })}
          </tr>
        </thead>
        <tbody>{items.map(item => {
          const selectionId = traceListSelectionId(item);
          const detail = hrefFor(item);
          const selected = Boolean(selectionId && selection.includes(selectionId));
          return <tr key={item.executionId} tabIndex={0} aria-label={t('tracePage.openTraceDetail', { id: item.executionId })}
            onClick={event => { if (!interactive(event.target)) onOpen(detail); }}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || event.key !== 'Enter') return;
              event.preventDefault();
              onOpen(detail);
            }}
            className={cn('cursor-pointer border-b border-border transition-colors hover:bg-background-secondary focus-visible:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              selected && 'bg-primary-subtle')}>
            <td className="px-3 py-2 text-sm text-foreground">{selectionId && <SelectionCheckbox checked={selected}
              label={t('tracePage.selectOneTrace', { id: selectionId })} onChange={() => onToggle(selectionId)} />}</td>
            {displayed.map(key => <td key={key} className="overflow-hidden px-3 py-2 text-sm text-foreground">
              {cell(key, item)}
            </td>)}
          </tr>;
        })}</tbody>
      </table> : empty}
      </div>
    </PageContent>
  </>;
}

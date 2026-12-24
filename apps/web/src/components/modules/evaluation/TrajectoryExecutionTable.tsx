'use client';

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { ColumnResize } from '@/components/shared/ui/ColumnResize';
import { useI18n } from '@/i18n/provider';
import type { TrajectoryResult, TrajectoryRun } from '@/lib/api/modules/evaluation/trajectory-evaluation';
import { summarizeTrajectoryExecution } from '@/lib/modules/evaluation/trajectory-analysis';

const prefix = 'evaluation.trajectoryExecutionTable.';
const minWidths = { caseW: 120, execW: 150, evalW: 160 };
const fixedWidths = [96, 86, 72, 72, 146];
const resizableColumns = ['caseW', 'execW', 'evalW'] as const;
const fixedColumns = ['status', 'result', 'resultScore', 'trajectoryScore', 'actions'] as const;
const storageKey = 'eval-exec-table-cols-v2';
const maximumWidth = 640;
type Column = typeof resizableColumns[number];
type Widths = Partial<Record<Column, number>>;

function readWidths(): Widths {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {};
    return Object.fromEntries(resizableColumns.flatMap(column => {
      const width = value[column];
      return typeof width === 'number' && Number.isFinite(width)
        ? [[column, Math.max(minWidths[column], Math.min(maximumWidth, width))]] : [];
    }));
  } catch {
    return {};
  }
}

export function useTrajectoryRetryFeedback(results?: TrajectoryResult[], run?: TrajectoryRun) {
  const [retries, setRetries] = useState(() => new Map<string, string>());
  useEffect(() => {
    if (!results) return;
    const revisions = new Map(results.map(row => [row.id, row.updatedAt]));
    setRetries(current => {
      const unresolved = new Map([...current].filter(([id, updatedAt]) => revisions.get(id) === updatedAt));
      return unresolved.size === current.size ? current : unresolved;
    });
  }, [results]);

  function markRetry(row: TrajectoryResult, pending: boolean) {
    setRetries(current => {
      const next = new Map(current);
      if (pending) next.set(row.id, row.updatedAt);
      else if (next.get(row.id) === row.updatedAt) next.delete(row.id);
      return next;
    });
  }

  const retrying = results?.filter(row => retries.get(row.id) === row.updatedAt) ?? [];
  const rows = retrying.length ? results?.map(row => retries.get(row.id) === row.updatedAt
    ? { ...row, status: 'running' as const, diagnostic: null, errorMessage: null } : row) : results;
  const displayRun = run && retrying.length && results?.length === run.traceCount ? {
    ...run,
    doneCount: rows?.filter(row => row.status === 'done').length ?? 0,
    runningCount: rows?.filter(row => row.status === 'running' || row.status === 'pending').length ?? 0,
    failedCount: rows?.filter(row => row.status === 'failed').length ?? 0,
  } : run;
  return { rows, markRetry, displayRun };
}

export function TrajectoryExecutionTable({ initiallyExpanded, run, rows, bothScoresExpected, feedback, children }: {
  initiallyExpanded: boolean;
  run: Pick<TrajectoryRun, 'traceCount' | 'runningCount' | 'failedCount'>;
  rows?: readonly TrajectoryResult[];
  bothScoresExpected: boolean;
  feedback: ReactNode;
  children: ReactNode;
}) {
  const { t, localeTag } = useI18n();
  const panelId = useId();
  const headingId = useId();
  const progress = useMemo(() => summarizeTrajectoryExecution(rows ?? [], run, bothScoresExpected), [rows, run, bothScoresExpected]);
  const needsAttention = progress.running > 0 || progress.failed > 0;
  const [open, setOpen] = useState<boolean | undefined>();
  const expanded = open ?? (initiallyExpanded || needsAttention);
  useEffect(() => {
    if (needsAttention) setOpen(current => current ?? true);
  }, [needsAttention]);
  const format = (value: number) => value.toLocaleString(localeTag);
  const [widths, setWidths] = useState<Widths>({});
  useEffect(() => { setWidths(readWidths()); }, []);
  const minWidth = resizableColumns.reduce((sum, column) => sum + (widths[column] ?? minWidths[column]),
    fixedWidths.reduce((sum, width) => sum + width, 0));
  function resize(column: Column, width: number) {
    const next = { ...widths, [column]: width };
    setWidths(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch {}
  }

  return <section aria-labelledby={headingId} className="min-w-0 overflow-hidden rounded-[10px] border border-border bg-card">
    <h2>
      <button id={headingId} type="button" aria-expanded={expanded} aria-controls={panelId}
        onClick={() => setOpen(!expanded)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-background-secondary sm:flex">
        <span className="min-w-0 flex-1 text-sm font-semibold">{t(prefix + 'title')}</span>
        <span className="col-span-2 row-start-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground-muted">
          <span>{t(prefix + 'evaluated', { scored: format(progress.scored), total: format(progress.total) })}</span>
          {progress.overall !== null && <span className={progress.overall >= 80 ? 'text-success' : progress.overall >= 60 ? 'text-warning' : 'text-error'}>
            {t(prefix + 'average', { score: format(progress.overall) })}
          </span>}
          {progress.running > 0 && <span className="inline-flex items-center gap-1 font-medium text-primary">
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-current motion-safe:animate-pulse" />
            {t(prefix + 'inProgress', { count: format(progress.running) })}
          </span>}
          {progress.partial > 0 && <span className="font-medium text-warning">◐ {t(prefix + 'partialCount', { count: format(progress.partial) })}</span>}
          {progress.failed > 0 && <span className="font-medium text-error">⚠ {t(prefix + 'failedCount', { count: format(progress.failed) })}</span>}
        </span>
        <ChevronRight aria-hidden className={'col-start-2 row-start-1 size-4 shrink-0 text-foreground-muted' + (expanded ? ' rotate-90' : '')} />
      </button>
    </h2>
    <div id={panelId} hidden={!expanded} className="border-t border-border">
      {expanded && feedback && <div className="px-3 py-2">{feedback}</div>}
      {expanded && !!rows?.length && <div className="max-h-[460px] overflow-auto overscroll-contain">
        <table aria-label={t(prefix + 'title')} className="w-full table-fixed text-left text-xs" style={{ minWidth }}>
          <colgroup>
            {resizableColumns.map(column => <col key={column} style={{ width: widths[column] }} />)}
            {fixedColumns.map((column, index) => <col key={column} style={{ width: fixedWidths[index] }} />)}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-background-secondary text-foreground-secondary">
            <tr className="border-b border-border">
              {resizableColumns.map(column => {
                const label = t(prefix + column);
                return <th key={column} scope="col" className="relative px-3 py-2 pr-4">
                  {label}
                  <ColumnResize label={t('tracePage.resizeColumn', { name: label })} min={minWidths[column]} max={maximumWidth}
                    width={widths[column] ?? minWidths[column]} onResize={width => resize(column, width)} />
                </th>;
              })}
              {fixedColumns.map(column => <th key={column} scope="col"
                className={'whitespace-nowrap px-3 py-2' + (column.endsWith('Score') ? ' text-right' : '')}>{t(prefix + column)}</th>)}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>}
    </div>
  </section>;
}

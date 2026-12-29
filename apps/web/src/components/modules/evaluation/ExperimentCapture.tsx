'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/shared/ui/dialog';
import { Pagination } from '@/components/modules/diagnosis/pagination';
import { useI18n } from '@/i18n/provider';
import type { Experiment } from '@/lib/api/modules/evaluation/evaluation';
import type { BackflowResult } from '@/lib/api/modules/evaluation/dataset-backflow';
import { createExperimentManagementApi, type ExperimentCaseRow } from '@/lib/api/modules/evaluation/experiment-management';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { captureExperimentTraces, experimentTraceSelectionLimit } from '@/lib/modules/evaluation/experiment-trace-source';
import { TraceDatasetBackflow } from './TraceDatasetBackflow';

const api = createExperimentManagementApi();
const k = 'evaluation.compare.';

export function ExperimentCapture({ projectId, experiment, initial, onClose, onSaved }: {
  projectId: string; experiment: Experiment; initial?: ExperimentCaseRow[];
  onClose(): void; onSaved(result: BackflowResult): void;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [rows, setRows] = useState<ExperimentCaseRow[]>();
  const [selection, setSelection] = useState<Map<string, ExperimentCaseRow>>(() => new Map(initial?.map(row => [row.id, row])));
  const [confirm, setConfirm] = useState(Boolean(initial?.length));
  const [error, setError] = useState('');
  const { plan } = experiment;
  useEffect(() => {
    if (confirm) return;
    const request = new AbortController();
    setRows(undefined);
    setError('');
    api.listCases(projectId, experiment.id, { page, limit: 10 }, request.signal).then(data => {
      if (request.signal.aborted) return;
      setRows(data.cases);
      setTotal(data.caseTotal ?? data.cases.length);
    }).catch(failure => { if (!request.signal.aborted) setError(errorMessage(failure)); });
    return () => request.abort();
  }, [projectId, experiment.id, page, confirm]);
  if (plan.mode !== 'score_only') return null;
  function toggle(list: ExperimentCaseRow[], enabled: boolean) {
    const next = new Map(selection);
    for (const row of list) {
      if (!enabled) next.delete(row.id);
      else if (next.size < experimentTraceSelectionLimit) next.set(row.id, row);
    }
    setSelection(next);
  }
  const data = captureExperimentTraces(plan.evidence, [...selection.values()]);
  if (confirm) return <TraceDatasetBackflow projectId={projectId} {...data} initialName={experiment.name}
    onClose={onClose} onSaved={onSaved} />;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-4xl">
      <DialogTitle>{t(k + 'pickTraces')}</DialogTitle>
      <DialogDescription>{t(k + 'captureHint')} {total > experimentTraceSelectionLimit && t(k + 'limit')}</DialogDescription>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      <div className="min-h-48 overflow-auto rounded-lg border border-card-border text-xs">
        <table className="w-full table-fixed text-left">
          <thead className="bg-background-secondary"><tr>
            <th className="w-10 p-3"><input aria-label={t(k + 'allPage')} type="checkbox" disabled={!rows?.length}
              checked={Boolean(rows?.length && rows.every(row => selection.has(row.id)))} onChange={e => toggle(rows ?? [], e.target.checked)} /></th>
            <th className="w-1/4 p-3">{t(k + 'trace')}</th><th className="p-3">{t(k + 'case')}</th>
            <th className="p-3">{t(k + 'actual')}</th><th className="p-3">{t(k + 'referenceLabel')}</th>
          </tr></thead>
          <tbody>{rows?.map(row => <tr key={row.id} className="border-t border-border">
            <td className="p-3"><input type="checkbox" aria-label={row.id} checked={selection.has(row.id)}
              disabled={!selection.has(row.id) && selection.size >= experimentTraceSelectionLimit} onChange={e => toggle([row], e.target.checked)} /></td>
            {[row.traceId, row.input, row.actualOutput, row.expectedOutput].map((v, i) =>
              <td key={i} className="truncate p-3" title={v}>{v || '-'}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <Pagination page={page} total={total} pageSize={10} onPageChange={setPage} />
      <DialogFooter>
        <span className="mr-auto self-center text-xs text-foreground-muted">{t(k + 'count', { count: selection.size, total })}</span>
        <Button variant="outline" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
        <Button size="sm" disabled={!selection.size || data.sources.length !== selection.size} onClick={() => setConfirm(true)}>{t(k + 'next')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

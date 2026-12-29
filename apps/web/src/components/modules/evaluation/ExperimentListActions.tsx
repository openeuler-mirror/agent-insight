'use client';

import Link from 'next/link';
import { useI18n } from '@/i18n/provider';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import type { useEvaluationMutation } from './useEvaluationMutation';
import { useSameConfigExperiment } from './useSameConfigExperiment';

const management = createExperimentManagementApi();

export function ExperimentListActions({ projectId, id, status, benchmark, operation, onChanged,
  onCreated, onReuse, canReuse = true }: {
  projectId: string;
  id: string;
  status: string;
  benchmark: boolean;
  operation: ReturnType<typeof useEvaluationMutation>;
  onChanged(): void;
  onCreated?(id: string): void;
  onReuse?(): void;
  canReuse?: boolean;
}) {
  const { t } = useI18n();
  const sameConfig = useSameConfigExperiment(projectId, id, operation.run);
  const active = status === 'running' || status === 'queued';
  const reuseLabel = t('evaluation.experimentList.reuseConfiguration');

  function remove() {
    if (!window.confirm(t(active ? 'evaluation.experimentManagement.deleteThisExperimentRunningTasksWill' : 'evaluation.experimentList.confirmDelete'))) return;
    void operation.run('delete', async signal => {
      await management.deleteExperiment(projectId, id, signal);
      if (!signal.aborted) onChanged();
    });
  }

  return <>
    <div className="flex items-center gap-2 whitespace-nowrap">
      {canReuse && <>
        <button type="button" disabled={operation.busy} title={sameConfig.title}
          className="text-primary hover:underline disabled:opacity-50" onClick={() => sameConfig.start(benchmark, onCreated)}>
          {sameConfig.label ?? t('evaluation.experimentList.sameConfiguration')}
        </button>
        {operation.busy ? <span className="text-foreground-muted">{reuseLabel}</span>
          : onReuse ? <button type="button" className="text-primary hover:underline" onClick={onReuse}>{reuseLabel}</button>
          : <Link href={'/experiments/new?reuseFrom=' + encodeURIComponent(id)} className="text-primary hover:underline">{reuseLabel}</Link>}
      </>}
      <button type="button" disabled={operation.busy} className="text-error hover:underline disabled:opacity-50" onClick={remove}>
        {t(active ? 'evaluation.experimentList.stopAndDelete' : 'common.delete')}
      </button>
    </div>
    {sameConfig.notice && <p role="status" className="mt-2 max-w-sm whitespace-normal text-foreground-muted">{sameConfig.notice}</p>}
    {operation.error && <p role="alert" className="mt-2 max-w-sm whitespace-normal break-words text-error">{operation.error}</p>}
  </>;
}

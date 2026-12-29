import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type DatasetSummary, type ExperimentEvidence } from '@/lib/api/modules/evaluation/evaluation';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { applyDatasetReferences, type ReferenceTarget } from '@/lib/modules/evaluation/experiment-reference-import';

const datasetsApi = createEvaluationClient();
export function ExperimentReferenceImport({ projectId, baseDatasetId, datasets, nextDatasetPage, loadingDatasets, onLoadDatasets, targets, onApply }: {
  projectId: string;
  baseDatasetId?: string;
  datasets: readonly DatasetSummary[];
  nextDatasetPage?: string;
  loadingDatasets: boolean;
  onLoadDatasets: () => void;
  targets: readonly ReferenceTarget[];
  onApply: (updates: ReadonlyMap<string, ExperimentEvidence>) => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController>(undefined);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState<ReturnType<typeof applyDatasetReferences>['counts']>();
  const sources = datasets.filter(item => item.id !== baseDatasetId && item.datasetKind !== 'benchmark' && item.caseCount > 0 &&
    (item.generationStatus === undefined || item.generationStatus === 'published'));
  useEffect(() => () => pending.current?.abort(), []);

  async function importReferences() {
    const source = sources.find(item => item.id === selected);
    if (!source || pending.current) return;
    const active = new AbortController();
    pending.current = active;
    setBusy(true);
    setError('');
    setSummary(undefined);
    try {
      const version = await datasetsApi.get(projectId, source.id, source.revision, active.signal);
      if (active.signal.aborted) return;
      const { updates, counts } = applyDatasetReferences(targets, version);
      onApply(updates);
      setSummary(counts);
      dialog.current?.close();
    } catch (failure) {
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  return <>
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline"
        onClick={() => { setError(''); dialog.current?.showModal(); }}><Upload size={14} />{t('evaluation.experimentReferenceImport.open')}</Button>
      {summary && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentReferenceImport.summary', summary)}</p>}
      {!!summary?.invalidCatalogs && <p role="status" className="text-sm text-foreground-muted">
        {t('evaluation.experimentReferenceImport.invalidCatalogs', { count: summary.invalidCatalogs })}
      </p>}
    </div>
    <dialog ref={dialog} aria-labelledby="reference-import-title" onCancel={event => { if (busy) event.preventDefault(); }}
      className="m-auto w-full max-w-lg rounded-lg border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-foreground/25">
      <h3 id="reference-import-title" className="font-semibold">{t('evaluation.experimentReferenceImport.open')}</h3>
      <p className="my-2 text-sm text-foreground-muted">{t('evaluation.experimentReferenceImport.description')}</p>
      <label className="block space-y-1 text-sm">
        <span>{t('evaluation.experimentReferenceImport.source')}</span>
        <ChoiceSelect label={t('evaluation.experimentReferenceImport.source')} className="w-full" value={selected}
          disabled={busy} onValueChange={setSelected}>
          <option value="">{t('evaluation.experimentReferenceImport.choose')}</option>
          {sources.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
        </ChoiceSelect>
      </label>
      {nextDatasetPage && <Button className="mt-2" type="button" size="sm" variant="outline" disabled={busy || loadingDatasets}
        onClick={onLoadDatasets}>{t('evaluation.experimentForm.loadMoreDatasets')}</Button>}
      {error && <p role="alert" className="mt-2 break-words text-sm text-error">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => dialog.current?.close()}>{t('common.cancel')}</Button>
        <Button type="button" size="sm" disabled={busy || !selected} onClick={() => void importReferences()}>
          {t(busy ? 'evaluation.experimentReferenceImport.importing' : 'evaluation.experimentReferenceImport.import')}
        </Button>
      </div>
    </dialog>
  </>;
}

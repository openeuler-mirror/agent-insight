'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useCallback, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import { createSpecializedEvaluationApi, type TriggerItemInput, type TriggerSet } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { datasetTriggerCases } from '@/lib/api/modules/evaluation/trigger-set-import';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';

const evaluations = createEvaluationClient();
const triggerSets = createSpecializedEvaluationApi();
const field = 'w-full rounded-md border border-border bg-background p-2 text-sm';
type EditableItem = TriggerItemInput & { id: string };

function DatasetImport({ projectId, items, onImport, disabled }: {
  projectId: string;
  items: TriggerItemInput[];
  onImport: (items: TriggerItemInput[], mode: 'append' | 'version') => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const [datasetId, setDatasetId] = useState('');
  const [revision, setRevision] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');
  const readDatasets = useCallback((signal: AbortSignal) => evaluations.list(projectId, cursor, signal), [projectId, cursor]);
  const datasets = useInsightRead(readDatasets, open);
  const readVersion = useCallback((signal: AbortSignal) => evaluations.get(projectId, datasetId, revision, signal),
    [projectId, datasetId, revision]);
  const dataset = useInsightRead(readVersion, open && Boolean(datasetId));

  function apply(mode: 'append' | 'version') {
    if (!dataset?.data) return;
    const entries = datasetTriggerCases(dataset.data.cases, items, new Set(selected));
    if (!entries.length) {
      setError(t('evaluation.triggerSetEditor.allSelectedQueriesAreEmptyOr') + ' · WEB_TRIGGER_DATASET_NO_NEW_ITEMS');
      return;
    }
    onImport(entries, mode);
    setError('');
    setOpen(false);
  }

  return <section className="space-y-2">
    <Button type="button" variant="outline" size="sm" aria-expanded={open} disabled={disabled}
      onClick={() => setOpen(value => !value)}>{t('evaluation.triggerSetEditor.importFromDataset')}</Button>
    {open && <>
      <InsightReadState state={datasets} loading={t('evaluation.triggerSetEditor.loadingDatasets')} />
      {datasets?.data && <div className="flex flex-wrap gap-2">
        <label className="grid gap-1">{t('evaluation.triggerSetEditor.datasetVersion')}
          <ChoiceSelect label={t('evaluation.triggerSetEditor.datasetVersion')} className="w-full min-w-48" value={datasetId} disabled={disabled}
            onValueChange={nextValue => {
              setDatasetId(nextValue);
              setRevision(datasets.data.items.find(item => item.id === nextValue)?.revision ?? '');
              setSelected([]);
              setError('');
            }}>
            <option value="">{t('evaluation.triggerSetEditor.selectADataset')}</option>
            {datasets.data.items.map(item => <option key={item.id} value={item.id}>{item.name} · {item.revision}</option>)}
          </ChoiceSelect>
        </label>
        {cursor && <Button type="button" variant="outline" size="sm" disabled={disabled}
          onClick={() => { setDatasetId(''); setSelected([]); setCursor(undefined); }}>{t('evaluation.triggerSetEditor.firstPage')}</Button>}
        {datasets.data.nextCursor && <Button type="button" variant="outline" size="sm" disabled={disabled}
          onClick={() => { setDatasetId(''); setSelected([]); setCursor(datasets.data.nextCursor); }}>{t('evaluation.triggerSetEditor.nextPage')}</Button>}
      </div>}
      {datasetId && <InsightReadState state={dataset} loading={t('evaluation.triggerSetEditor.loadingCasesFromThePinnedVersion')} />}
      {dataset?.data && <>
        <fieldset className="max-h-52 space-y-1 overflow-auto" disabled={disabled}>
          <legend>{t('evaluation.triggerSetEditor.selectedInputsAreImportedAsPositive')}</legend>
          {dataset.data.cases.map(item => <label key={item.id} className="flex gap-2 break-words">
            <input type="checkbox" checked={selected.includes(item.id)} onChange={event => setSelected(value =>
              event.target.checked ? [...value, item.id] : value.filter(id => id !== item.id))} />{item.input}
          </label>)}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled || !selected.length}
            onClick={() => apply('append')}>{t('evaluation.triggerSetEditor.addToTheCurrentDraft')}</Button>
          <Button type="button" size="sm" disabled={disabled || !selected.length} onClick={() => apply('version')}>{t('evaluation.triggerSetEditor.importAsNewVersion')}</Button>
        </div>
      </>}
      {error && <p role="alert" className="text-error">{error}</p>}
    </>}
  </section>;
}

export function TriggerSetEditor({ projectId, skillName, original, onSave, onClose }: {
  projectId: string;
  skillName: string;
  original: TriggerSet | null;
  onSave: (set: TriggerSet) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [description, setDescription] = useState(original?.description ?? '');
  const [items, setItems] = useState<EditableItem[]>(original?.items ?? []);
  const [validationError, setValidationError] = useState('');
  const mutation = useEvaluationMutation();
  function change(id: string, patch: Partial<EditableItem>) {
    setItems(value => value.map(item => item.id === id
      ? { ...item, ...patch, source: item.source === 'user-added' ? 'user-added' : 'user-edited' } : item));
  }
  function add(shouldTrigger: boolean) {
    setItems(value => [...value, { id: crypto.randomUUID(), query: '', shouldTrigger, source: 'user-added' }]);
  }

  return <section className="space-y-3 rounded-md border border-border p-4 text-sm">
    <h3 className="font-medium">{original ? t('evaluation.triggerSetEditor.editTheLatestReadyVersionV', { version: original.version }) : t('evaluation.triggerSetEditor.createAManualDataset')}</h3>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      const cleaned = items.map(item => ({ ...item, query: item.query.trim(), rationale: item.rationale?.trim() || undefined }));
      if (cleaned.some(item => !item.query)) {
        setValidationError(t('evaluation.triggerSetEditor.enterAQueryForEachCase') + ' · WEB_TRIGGER_QUERY_REQUIRED');
        return;
      }
      setValidationError('');
      const payload = { versionId: original?.id, description: description.trim(), items: cleaned };
      void mutation.run(JSON.stringify(payload), async (signal, key) => {
        const result = await triggerSets.saveTriggerSet(projectId, skillName, payload, key, signal);
        if (!signal.aborted) onSave(result.set);
      });
    }}>
      <fieldset className="space-y-3" disabled={mutation.busy}>
        <label className="block">{t('evaluation.triggerSetEditor.datasetDescription')}<Input value={description} onChange={event => setDescription(event.target.value)} /></label>
        {items.map((item, index) => <fieldset className="space-y-2 rounded border border-border p-2" key={item.id}>
          <legend>{t('evaluation.triggerSetEditor.case', { value1: index + 1 })}</legend>
          <label className="block">{t('evaluation.triggerSetEditor.query')}<textarea className={field} value={item.query} required onChange={event =>
            change(item.id, { query: event.target.value })} /></label>
          <label className="block">{t('evaluation.triggerSetEditor.judgmentRationale')}<textarea className={field} value={item.rationale ?? ''} onChange={event =>
            change(item.id, { rationale: event.target.value })} /></label>
          <div className="flex items-center gap-3">
            <label className="flex gap-2"><input type="checkbox" checked={item.shouldTrigger} onChange={event =>
              change(item.id, { shouldTrigger: event.target.checked })} />{t('evaluation.triggerSetEditor.shouldTrigger')}</label>
            <Button type="button" variant="outline" size="sm" onClick={() => setItems(value => value.filter(other => other.id !== item.id))}>{t('evaluation.triggerSetEditor.removeCase')}</Button>
          </div>
        </fieldset>)}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => add(true)}>{t('evaluation.triggerSetEditor.addPositiveExample')}</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => add(false)}>{t('evaluation.triggerSetEditor.addNegativeExample')}</Button>
        </div>
        <Button type="submit" size="sm">{t('evaluation.triggerSetEditor.saveDataset')}</Button>
        <Button type="button" variant="outline" size="sm" className="ml-2" onClick={onClose}>{t('evaluation.triggerSetEditor.closeEditor')}</Button>
      </fieldset>
    </form>
    <DatasetImport projectId={projectId} items={items} disabled={mutation.busy} onImport={(entries, mode) => {
      setValidationError('');
      if (mode === 'append') {
        setItems(value => [...value, ...entries.map(item => ({ ...item, id: crypto.randomUUID() }))]);
      } else {
        if (!window.confirm(t('evaluation.triggerSetEditor.importAsANewVersionAnd'))) return;
        void mutation.run(JSON.stringify(entries), async (signal, key) => {
          const created = await triggerSets.uploadTriggerSet(projectId, skillName, entries, t('evaluation.triggerSetEditor.importFromDataset'), key, signal);
          if (!signal.aborted) onSave(created.set);
        });
      }
    }} />
    {(validationError || mutation.error) && <p role="alert" className="text-error">{validationError || mutation.error}</p>}
  </section>;
}

'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type DatasetDraft, type DatasetVersion } from '@/lib/api/modules/evaluation/evaluation';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { editableDataset } from '@/lib/modules/evaluation/dataset-presentation';
import { Input } from '@/components/shared/ui/input';

const api = createEvaluationClient();
const kindOptions = ['ideal_output', 'trajectory', 'reliability'] as const;

export function DatasetDefinitionDialog({ projectId, existing, imported, onClose, onSaved }: {
  projectId: string;
  existing?: DatasetVersion;
  imported?: DatasetDraft;
  onClose: () => void;
  onSaved: (result: DatasetVersion) => void;
}) {
  const { t } = useI18n();
  const metadataOnly = existing?.generationSource === 'trace';
  const [kind, setKind] = useState(imported?.datasetKind ?? (existing?.datasetKind === 'benchmark' ? undefined : existing?.datasetKind) ?? 'ideal_output');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController>(undefined);
  const retry = useRef<{ fingerprint: string; key: string }>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape' && !request.current) onClose(); };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [onClose]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') ?? '').trim();
    if (!name) {
      setError(t('evaluation.datasetParity.nameRequired') + ' · WEB_DATASET_NAME_REQUIRED');
      return;
    }
    const metadata = { name, description: String(form.get('description') ?? '').trim() };
    const draft: DatasetDraft = metadataOnly ? metadata : {
      ...(existing ? editableDataset(existing) : imported),
      ...metadata,
      datasetKind: kind,
    };
    const fingerprint = JSON.stringify(draft);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: requestUuid() };
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      const key = retry.current.key;
      const result = existing
        ? metadataOnly
          ? await api.replaceGeneratedMetadata(projectId, existing.id, existing.revision, metadata, key, controller.signal)
          : await api.replace(projectId, existing.id, existing.revision, draft, key, controller.signal)
        : await api.create(projectId, draft, key, controller.signal);
      if (!controller.signal.aborted) onSaved(result);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const columns = [
    { name: 'input', required: kind === 'reliability', description: t('evaluation.datasetWorkspace.input') },
    { name: 'reference_output', required: false, description: t('evaluation.datasetWorkspace.referenceOutput') },
    ...(kind === 'trajectory' ? [{ name: 'trajectory', required: false, description: t('evaluation.datasetWorkspace.referenceTrajectory') }] : []),
    ...(kind === 'reliability' ? [{ name: 'fault_injection_type', required: true, description: t('evaluation.datasetWorkspace.faultMode') }] : []),
  ];
  return <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/45 p-5" role="presentation"
    onClick={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <form className="ai-card flex max-h-[92vh] w-full max-w-[920px] flex-col overflow-hidden border border-border p-0 shadow-xl"
      role="dialog" aria-modal="true" aria-labelledby="dataset-editor-title" onSubmit={save}>
      <div className="space-y-4 overflow-auto px-5 pb-2 pt-5">
        <div>
          <h2 className="ai-section-title" id="dataset-editor-title">{existing ? t('evaluation.datasetParity.editDefinition') : t('evaluation.datasetWorkspace.createDataset')}</h2>
          <p className="ai-section-hint">{t(existing?.generationSource === 'trace' ? 'evaluation.datasetParity.traceDefinitionHint' : 'evaluation.datasetParity.definitionHint')}</p>
        </div>
        {Boolean(imported?.cases?.length) && <p className="rounded-lg border border-border bg-background-secondary p-2 text-sm">
          {t('evaluation.datasetParity.importedCases', { count: imported!.cases!.length })}
        </p>}
        {error && <p role="alert" className="rounded-lg border border-error-subtle-border bg-error-subtle p-2 text-sm text-error">{error}</p>}
        <fieldset className="space-y-4" disabled={saving}>
          <section>
            <h3 className="ai-section-title mb-2">{t('evaluation.datasetParity.basicInfo')}</h3>
            <label className="mb-2 block text-sm">{t('evaluation.datasetWorkspace.name')} *
              <Input className="mt-1" name="name" autoFocus required defaultValue={existing?.name ?? imported?.name} maxLength={50}
                placeholder={t('evaluation.datasetParity.namePlaceholder')} />
            </label>
            <label className="block text-sm">{t('evaluation.datasetParity.description')}
              <textarea className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2" name="description" rows={3} maxLength={200}
                defaultValue={existing?.description ?? imported?.description} placeholder={t('evaluation.datasetParity.descriptionPlaceholder')} />
            </label>
          </section>

          {!metadataOnly && <>
            <section>
              <h3 className="ai-section-title">{t('evaluation.datasetParity.configureColumns')}</h3>
              <p className="ai-section-hint mb-2">{t('evaluation.datasetParity.configureColumnsHint')}</p>
              <div className="grid gap-2 sm:grid-cols-3">
                {kindOptions.map(option => <button type="button" key={option}
                  aria-pressed={kind === option}
                  className={'rounded-[10px] border bg-background-secondary px-3.5 py-3 text-left ' + (kind === option ? 'border-2 border-primary' : 'border-border')}
                  onClick={() => setKind(option)}>
                  <span className="mb-1 block font-semibold">{t('evaluation.datasetParity.category.' + option)}</span>
                  <span className="block text-xs text-foreground-muted">{t('evaluation.datasetParity.categoryHint.' + option)}</span>
                </button>)}
              </div>
            </section>

            <section>
              <h3 className="ai-section-title">{t('evaluation.datasetParity.defaultColumns')}</h3>
              <p className="ai-section-hint mb-2">{t('evaluation.datasetParity.columnsHint')}</p>
              <div className="overflow-auto rounded-lg border border-border">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border bg-background-secondary text-foreground-muted">
                    <tr>{['fieldName', 'fieldType', 'required', 'description'].map(label => <th key={label} className="px-3.5 py-2">{t('evaluation.datasetParity.' + label)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {columns.map(field => <tr key={field.name} className="border-b border-border last:border-0">
                      <td className="px-3.5 py-2"><code>{field.name}</code></td>
                      <td className="px-3.5 py-2">{t(field.name === 'trajectory' ? 'evaluation.datasetParity.fieldType.json' : 'evaluation.datasetParity.fieldType.text')}</td>
                      <td className="px-3.5 py-2">{t(field.required ? 'evaluation.datasetParity.yes' : 'evaluation.datasetParity.no')}</td>
                      <td className="px-3.5 py-2">{field.description}</td>
                    </tr>)}
                  </tbody>
                </table>
              </div>
            </section>
            <p className="ai-section-hint pb-3">{t('evaluation.datasetParity.itemsHint')}</p>
          </>}
        </fieldset>
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-border bg-card px-5 py-3">
        <button type="button" className="ai-btn-s" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className="ai-btn-p" disabled={saving}>{t(saving ? 'evaluation.datasetWorkspace.saving' : 'evaluation.datasetWorkspace.saveDataset')}</button>
      </footer>
    </form>
  </div>;
}

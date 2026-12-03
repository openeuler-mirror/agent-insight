'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { getUiErrorMessage } from '@/i18n/client-message';
import { Input } from '@/components/ui/input';
import { parseDatasetCases, type DatasetCase, type DatasetField } from '@/lib/dataset-presentation';
import type { FaultMode } from '@/lib/api/benchmark';
import { conversationFromForm, DatasetConversationFields, newConversationTurn, type ConversationTurn } from './DatasetConversationFields';
import { DatasetToolCatalog } from './DatasetToolCatalog';
import styles from './DatasetItems.module.css';

const control = 'mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';

function ItemDialog({ title, subtitle, busy, error, children, onClose, onSubmit, submitLabel }: {
  title: string; subtitle?: string; busy: boolean; error?: string; children: ReactNode; onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void; submitLabel?: string;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);

  return <dialog ref={dialogRef} className={styles.modalBackdrop} aria-labelledby="dataset-item-dialog-title"
    onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form className={styles.modalPanel} onSubmit={onSubmit}>
      <div className={styles.modalHeader}>
        <div className={styles.modalTitleWrap}>
          <h2 className={styles.modalTitle} id="dataset-item-dialog-title">{title}</h2>
          {subtitle && <p className={styles.modalSubtitle}>{subtitle}</p>}
        </div>
        <button type="button" className={styles.modalClose} aria-label={t('common.close')} disabled={busy} onClick={onClose}>×</button>
      </div>
      <div className={styles.modalBody}>
        <fieldset className="min-w-0 space-y-3" disabled={busy}>
          {children}
          {error && <p className={styles.modalError} role="alert">{error}</p>}
        </fieldset>
      </div>
      <div className={styles.modalFooter}>
        <button type="button" className={styles.btnGhost} disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className={styles.btnPrimary} disabled={busy}>{busy ? t('evaluation.datasetWorkspace.saving') : submitLabel ?? t('common.save')}</button>
      </div>
    </form>
  </dialog>;
}

export function CaseEditor({ row, fields, kind, modes, editing, busy, error, onClose, onSave }: {
  row: DatasetCase; fields: DatasetField[]; kind: 'ideal_output' | 'trajectory' | 'reliability'; modes: FaultMode[];
  editing: boolean; busy: boolean; error?: string; onClose: () => void; onSave: (row: DatasetCase) => void;
}) {
  const { locale, t } = useI18n();
  const [localError, setLocalError] = useState('');
  const [turns, setTurns] = useState<ConversationTurn[]>(() =>
    kind !== 'reliability' && Array.isArray(row.values.turns) ? row.values.turns as ConversationTurn[] : []);
  const [faultId, setFaultId] = useState(typeof row.values.fault_injection_type === 'string' ? row.values.fault_injection_type : '');
  const mode = modes.find(option => option.id === faultId);
  const faultFields = new Set(['fault_injection_type', 'submode', ...modes.flatMap(option => option.parameters.map(parameter => parameter.key))]);
  const custom = fields.filter(field => kind === 'reliability' ? !faultFields.has(field.key) : field.key !== 'turns');

  function valueField(form: FormData, key: string, type: DatasetField['type'], values: DatasetCase['values']) {
    const source = String(form.get('value:' + key) ?? '').trim();
    if (!source) { delete values[key]; return; }
    values[key] = type === 'number' ? Number(source) : type === 'json' ? JSON.parse(source) : type === 'boolean' ? source === 'true' : source;
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = { ...row.values };
    try {
      for (const field of custom) valueField(form, field.key, field.type, values);
      if (kind === 'reliability') {
        for (const key of faultFields) delete values[key];
        values.fault_injection_type = faultId;
        const submode = form.get('submode');
        if (submode) values.submode = submode;
        for (const parameter of mode?.parameters ?? []) {
          valueField(form, parameter.key, parameter.type === 'integer' ? 'number' : parameter.type === 'string' ? 'text' : parameter.type, values);
        }
      }
      const conversation = turns.length ? conversationFromForm(turns, form) : undefined;
      if (conversation) values.turns = conversation;
      const input = conversation?.[0].input ?? String(form.get('input') ?? '').trim();
      const expectedOutput = conversation?.at(-1)?.expectedOutput ?? String(form.get('output') ?? '');
      if (!input.trim() && !expectedOutput.trim()) {
        setLocalError(t('evaluation.datasetParity.caseInputOrOutput'));
        return;
      }
      onSave({
        ...row,
        input,
        expectedOutput,
        trajectory: kind === 'trajectory' ? String(form.get('trajectory') ?? '') : row.trajectory,
        values,
      });
    } catch {
      setLocalError(t('evaluation.datasetParity.invalidCaseFields') + ' · WEB_DATASET_INVALID_CASE_FIELDS');
    }
  }

  function controlFor(key: string, label: string, type: DatasetField['type'], required = false, min?: number, max?: number) {
    const value = row.values[key];
    const text = value === undefined || value === null ? '' : type === 'json' ? JSON.stringify(value, null, 2) : String(value);
    if (key === 'available_tools' && (type === 'json' || type === 'text')) {
      return <DatasetToolCatalog key={key} name={'value:' + key} label={label} value={value} />;
    }
    return <label key={key} className="block text-sm">{label}{required ? ' *' : ''}
      {type === 'boolean' ? <select className={control} name={'value:' + key} defaultValue={text} required={required}>
        <option value="">{t('common.none')}</option><option value="true">{t('evaluation.datasetParity.yes')}</option><option value="false">{t('evaluation.datasetParity.no')}</option>
      </select> : type === 'json' ? <textarea className={control + ' font-mono'} rows={3} name={'value:' + key} defaultValue={text} required={required} />
        : <Input name={'value:' + key} type={type === 'number' ? 'number' : 'text'} min={min} max={max}
          step={type === 'number' ? 'any' : undefined} defaultValue={text} required={required} />}
    </label>;
  }

  return <ItemDialog title={t(editing ? 'evaluation.datasetParity.editCase' : 'evaluation.datasetParity.addCase')}
    busy={busy} error={localError || error} onSubmit={save} onClose={onClose}>
    {turns.length ? <DatasetConversationFields turns={turns} onChange={setTurns} /> : <>
      <label className="block text-sm">{t('evaluation.datasetWorkspace.input')}{kind === 'reliability' ? ' *' : ''}
        <textarea name="input" className={control} defaultValue={row.input} rows={3} data-initial-focus required={kind === 'reliability'} />
      </label>
      <label className="block text-sm">{t('evaluation.datasetWorkspace.referenceOutput')}
        <textarea name="output" className={control} defaultValue={row.expectedOutput} rows={3} />
      </label>
      {kind !== 'reliability' && <button type="button" className="ai-btn-s" onClick={event => {
        const form = event.currentTarget.form;
        if (!form) return;
        const current = new FormData(form);
        setTurns([newConversationTurn(String(current.get('input') ?? ''), String(current.get('output') ?? '')), newConversationTurn()]);
      }}>{t('evaluation.datasetParity.configureTurns')}</button>}
    </>}
    {kind === 'trajectory' && <label className="block text-sm">{t('evaluation.datasetWorkspace.referenceTrajectory')}
      <textarea name="trajectory" className={control + ' font-mono'} defaultValue={row.trajectory} rows={5} />
    </label>}
    {kind === 'reliability' && <>
      <label className="block text-sm">{t('evaluation.datasetWorkspace.faultMode')} *
        <select className={control} value={faultId} required onChange={event => setFaultId(event.target.value)}>
          <option value="">{t('common.none')}</option>
          {faultId && !mode && <option value={faultId}>{faultId}</option>}
          {modes.map(option => <option key={option.id} value={option.id}>{locale === 'en' ? option.nameEn ?? option.name : option.name}</option>)}
        </select>
      </label>
      {!!mode?.submodes.length && <label key={faultId} className="block text-sm">{t('evaluation.datasetParity.submode')}
        <select className={control} name="submode" defaultValue={row.values.fault_injection_type === faultId ? String(row.values.submode ?? '') : ''}>
          <option value="">{t('common.none')}</option>
          {mode.submodes.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>}
      <div key={faultId} className="space-y-2">
        {mode?.parameters.map(parameter => controlFor(parameter.key, parameter.label, parameter.type === 'string' ? 'text' :
          parameter.type === 'integer' ? 'number' : parameter.type, parameter.required, parameter.min, parameter.max))}
      </div>
    </>}
    {custom.map(field => controlFor(field.key, field.label, field.type))}
  </ItemDialog>;
}

export function FieldEditor({ existing, busy, error, onClose, onSave }: {
  existing: DatasetField[]; busy: boolean; error?: string; onClose: () => void; onSave: (field: DatasetField) => void;
}) {
  const { t } = useI18n();
  const [localError, setLocalError] = useState('');
  return <ItemDialog title={t('evaluation.datasetParity.addField')} busy={busy} error={localError || error} onClose={onClose}
    onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const label = String(data.get('label') ?? '').trim();
      if (!label || existing.some(field => field.label === label)) {
        setLocalError(t('evaluation.datasetParity.uniqueFieldLabel') + ' · WEB_DATASET_FIELD_LABEL');
        return;
      }
      const type = data.get('type') as DatasetField['type'];
      onSave({ key: 'field_' + crypto.randomUUID().replaceAll('-', ''), label, type });
    }}>
    <label className="block text-sm">{t('evaluation.datasetParity.fieldName')}<Input name="label" data-initial-focus required maxLength={80} /></label>
    <label className="block text-sm">{t('evaluation.datasetParity.fieldType')}<select className={control} name="type">
      {(['text', 'number', 'boolean', 'json'] as const).map(type => <option key={type} value={type}>{t('evaluation.datasetParity.fieldType.' + type)}</option>)}
    </select></label>
  </ItemDialog>;
}

export function BatchCaseImport({ busy, error, onClose, onImport }: {
  busy: boolean; error?: string; onClose: () => void; onImport: (data: ReturnType<typeof parseDatasetCases>) => void;
}) {
  const { t } = useI18n();
  const [method, setMethod] = useState<'paste' | 'file'>('paste');
  const [file, setFile] = useState<File>();
  const [localError, setLocalError] = useState('');
  const [dragging, setDragging] = useState(false);
  return <ItemDialog title={t('evaluation.datasetParity.batchImport')} subtitle={t('evaluation.datasetParity.batchImportHint')}
    busy={busy} error={localError || error} onClose={onClose} submitLabel={t('evaluation.datasetWorkspace.importDataset')}
    onSubmit={event => {
      event.preventDefault();
      const text = String(new FormData(event.currentTarget).get('text') ?? '');
      void (async () => {
        try {
          const result = parseDatasetCases(method === 'file' && file ? await file.text() : text, method === 'file' ? file?.name : undefined);
          if (!result.cases.length) { setLocalError(t('evaluation.datasetParity.invalidImport') + ' · WEB_DATASET_IMPORT_EMPTY'); return; }
          onImport(result);
        } catch (failure) {
          setLocalError(getUiErrorMessage(failure) ?? t('evaluation.datasetParity.invalidImport') + ' · WEB_DATASET_IMPORT_INVALID');
        }
      })();
    }}>
    <div role="tablist" aria-label={t('evaluation.datasetParity.importMode')} className={styles.segmented}>
      <button type="button" role="tab" aria-selected={method === 'paste'} className={styles.segmentedBtn + (method === 'paste' ? ' ' + styles.segmentedBtnActive : '')}
        onClick={() => { setMethod('paste'); setLocalError(''); }}>{t('evaluation.datasetParity.pasteText')}</button>
      <button type="button" role="tab" aria-selected={method === 'file'} className={styles.segmentedBtn + (method === 'file' ? ' ' + styles.segmentedBtnActive : '')}
        onClick={() => { setMethod('file'); setLocalError(''); }}>{t('evaluation.datasetParity.uploadFile')}</button>
    </div>
    {method === 'paste' ? <textarea name="text" aria-label={t('evaluation.datasetParity.pasteText')} required className={styles.batchTextarea}
      placeholder={'[{"input":"…","reference_output":"…"}]'} rows={8} /> :
      <label className={styles.dropZone + (dragging ? ' ' + styles.dropZoneActive : '')}
        onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); setFile(event.dataTransfer.files[0]); }}>
        <Upload size={22} aria-hidden />
        <span className={styles.dropZoneTitle}>{file?.name ?? t('evaluation.datasetParity.dropOrUpload')}</span>
        <input type="file" className="sr-only" accept=".csv,.json,application/json,text/csv"
          onChange={event => setFile(event.currentTarget.files?.[0])} />
      </label>}
  </ItemDialog>;
}

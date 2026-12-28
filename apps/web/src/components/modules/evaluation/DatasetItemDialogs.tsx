'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { getUiErrorMessage } from '@/i18n/client-message';
import { Input } from '@/components/shared/ui/input';
import { datasetCaseTrajectory, evaluatorCatalogFieldKeyFromLabel, parseDatasetCases, parseGeneratedDatasetCases, meaningfulCaseValue, type DatasetCase, type DatasetField } from '@/lib/modules/evaluation/dataset-presentation';
import type { FaultMode } from '@/lib/api/modules/evaluation/benchmark';
import { conversationFromForm, DatasetConversationFields, newConversationTurn, type ConversationTurn } from './DatasetConversationFields';
import { DatasetToolCatalog } from './DatasetToolCatalog';
import styles from './DatasetItems.module.css';

const control = 'mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';

function ItemDialog({ title, subtitle, busy, error, children, onClose, onSubmit, submitLabel, caseLayout }: {
  title: string; subtitle?: string; busy: boolean; error?: string; children: ReactNode; onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void; submitLabel?: string; caseLayout?: 'single' | 'conversation';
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

  const backdrop = [styles.modalBackdrop, caseLayout && styles.caseBackdrop].filter(Boolean).join(' ');
  const panel = [styles.modalPanel, caseLayout && styles.casePanel, caseLayout === 'conversation' && styles.conversationPanel].filter(Boolean).join(' ');
  return <dialog ref={dialogRef} className={backdrop} aria-labelledby="dataset-item-dialog-title"
    onMouseDown={event => { if (event.button === 0 && event.target === event.currentTarget && !busy) onClose(); }}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form className={panel} onSubmit={onSubmit}>
      <div className={styles.modalHeader}>
        <div className={styles.modalTitleWrap}>
          <h2 className={styles.modalTitle} id="dataset-item-dialog-title">{title}</h2>
          {subtitle && <p className={styles.modalSubtitle}>{subtitle}</p>}
        </div>
        {!caseLayout && <button type="button" className={styles.modalClose} aria-label={t('common.close')} disabled={busy} onClick={onClose}>×</button>}
      </div>
      <div className={styles.modalBody}>
        <fieldset className="min-w-0 space-y-3" disabled={busy}>
          {children}
          {error && <p className={styles.modalError} role="alert">{error}</p>}
        </fieldset>
      </div>
      <div className={styles.modalFooter}>
        <button type="button" className={caseLayout ? 'ai-btn-s' : styles.btnGhost} disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className={caseLayout ? 'ai-btn-p' : styles.btnPrimary} disabled={busy}>
          {busy ? t('evaluation.datasetWorkspace.saving') : submitLabel ?? t('common.save')}
        </button>
      </div>
    </form>
  </dialog>;
}

export function CaseEditor({ row, fields, generated, kind, modes, editing, busy, error, onClose, onSave }: {
  row: DatasetCase; fields: DatasetField[]; generated?: boolean; kind: 'ideal_output' | 'trajectory' | 'reliability'; modes: FaultMode[];
  editing: boolean; busy: boolean; error?: string; onClose: () => void; onSave: (row: DatasetCase) => void;
}) {
  const { locale, t } = useI18n();
  const [localError, setLocalError] = useState('');
  const [caseText, setCaseText] = useState(() => ({ input: row.input, output: row.expectedOutput }));
  const [turns, setTurns] = useState<ConversationTurn[]>(() =>
    kind !== 'reliability' && Array.isArray(row.values.turns) ? row.values.turns as ConversationTurn[] : []);
  const conversationEnabled = turns.length > 0;
  const projectedInput = turns[0]?.input ?? caseText.input;
  const projectedOutput = turns.at(-1)?.expectedOutput ?? caseText.output;
  const [faultId, setFaultId] = useState(typeof row.values.fault_injection_type === 'string' ? row.values.fault_injection_type : '');
  const mode = modes.find(option => option.id === faultId);
  const faultFields = new Set(['fault_injection_type', 'submode', ...modes.flatMap(option => option.parameters.map(parameter => parameter.key))]);
  const custom = fields.filter(field => kind === 'reliability' ? !faultFields.has(field.key) : !['input', 'reference_output', 'turns', ...(kind === 'trajectory' ? ['trajectory', 'trace'] : [])].includes(field.key));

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
      const conversation = conversationEnabled ? conversationFromForm(turns, form) : undefined;
      if (conversation) values.turns = conversation;
      else if (kind !== 'reliability') delete values.turns;
      const inputText = String(form.get('input') ?? '');
      const outputText = String(form.get('output') ?? '');
      const input = conversation?.[0].input ?? (generated ? inputText : inputText.trim());
      const expectedOutput = conversation?.at(-1)?.expectedOutput ?? (generated ? outputText : outputText.trim());
      const trajectory = kind === 'trajectory' ? String(form.get('trajectory') ?? '').trim() : row.trajectory;
      const trajectoryChanged = kind === 'trajectory' && trajectory !== datasetCaseTrajectory(row).trim();
      if (trajectoryChanged && trajectory && (fields.find(field => field.key === 'trajectory' || field.key === 'trace')?.type ?? 'json') === 'json') {
        try { JSON.parse(trajectory); }
        catch {
          setLocalError(t('evaluation.datasetParity.invalidTrajectoryJson'));
          return;
        }
      }
      if (generated && (!input.trim() || !expectedOutput.trim())) {
        setLocalError(t('evaluation.datasetParity.generatedPairRequired'));
        return;
      }
      if (kind !== 'reliability') {
        if ('input' in values) values.input = input;
        if ('reference_output' in values) values.reference_output = expectedOutput;
        if (trajectoryChanged) {
          for (const key of ['trace', 'trajectory']) {
            if (!(key in values)) continue;
            if (typeof values[key] === 'object' && trajectory.trim()) values[key] = JSON.parse(trajectory);
            else values[key] = trajectory;
          }
        }
      }
      if (!input.trim() && !expectedOutput.trim() && !trajectory.trim() && !Object.values(values).some(meaningfulCaseValue)) {
        setLocalError(t('evaluation.datasetParity.caseInputOrOutput'));
        return;
      }
      onSave({
        ...row,
        input,
        expectedOutput,
        trajectory,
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
      {type === 'boolean' ? <ChoiceSelect label={label} className="mt-1 w-full" name={'value:' + key} defaultValue={text} required={required}>
        <option value="">{t('common.none')}</option><option value="true">{t('evaluation.datasetParity.yes')}</option><option value="false">{t('evaluation.datasetParity.no')}</option>
      </ChoiceSelect> : type === 'json' ? <textarea className={control + ' font-mono'} rows={3} name={'value:' + key} defaultValue={text} required={required} />
        : <Input name={'value:' + key} type={type === 'number' ? 'number' : 'text'} min={min} max={max}
          step={type === 'number' ? 'any' : undefined} defaultValue={text} required={required} />}
    </label>;
  }

  return <ItemDialog title={t(editing ? 'evaluation.datasetParity.editCase' : 'evaluation.datasetParity.addCase')}
    caseLayout={conversationEnabled ? 'conversation' : 'single'}
    busy={busy} error={localError || error} onSubmit={save} onClose={onClose} submitLabel={t('evaluation.datasetParity.saveDraft')}>
    <label className="block text-sm">{t('evaluation.datasetWorkspace.input')}{kind === 'reliability' ? ' *' : ''}
      <textarea name="input" className={control} rows={3} disabled={conversationEnabled} required={kind === 'reliability'}
        data-initial-focus={conversationEnabled ? undefined : ''} value={projectedInput}
        onChange={event => setCaseText({ ...caseText, input: event.target.value })} />
    </label>
    <label className="block text-sm">{t('evaluation.datasetWorkspace.referenceOutput')}
      <textarea name="output" className={control} rows={3} disabled={conversationEnabled} value={projectedOutput}
        onChange={event => setCaseText({ ...caseText, output: event.target.value })} />
    </label>
    {kind === 'trajectory' && <label className="block text-sm">{t('evaluation.datasetWorkspace.referenceTrajectory')}
      <textarea name="trajectory" className={control + ' font-mono'} defaultValue={datasetCaseTrajectory(row)} rows={5} />
    </label>}
    {kind === 'reliability' && <>
      <label className="block text-sm">{t('evaluation.datasetWorkspace.faultMode')} *
        <ChoiceSelect label={t('evaluation.datasetWorkspace.faultMode')} className="mt-1 w-full" value={faultId} required
          onValueChange={setFaultId}>
        <option value="">{t('evaluation.datasetParity.chooseFaultMode')}</option>
          {faultId && !mode && <option value={faultId}>{faultId}</option>}
        {modes.map(option => <option key={option.id} value={option.id}>
          {locale === 'en' ? option.nameEn ?? option.name : option.name}
          {option.injectionMethodLabel ? ' · ' + option.injectionMethodLabel : ''}
        </option>)}
        </ChoiceSelect>
      </label>
      {!!mode?.submodes.length && <label key={faultId} className="block text-sm">{t('evaluation.datasetParity.submode')}
        <ChoiceSelect label={t('evaluation.datasetParity.submode')} className="mt-1 w-full" name="submode"
          defaultValue={row.values.fault_injection_type === faultId ? String(row.values.submode ?? '') : ''}>
          <option value="">{t('common.none')}</option>
          {mode.submodes.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </ChoiceSelect>
      </label>}
      <div key={faultId} className="space-y-2">
        {mode?.parameters.map(parameter => controlFor(parameter.key, parameter.label, parameter.type === 'string' ? 'text' :
          parameter.type === 'integer' ? 'number' : parameter.type, parameter.required, parameter.min, parameter.max))}
      </div>
    </>}
    {custom.map(field => controlFor(field.key, field.key === 'should_trigger' ? t('evaluation.flow.should_trigger') : field.label, field.type))}
    {kind !== 'reliability' && <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" className="accent-primary" checked={conversationEnabled} data-initial-focus={conversationEnabled ? '' : undefined}
        onChange={event => {
          if (event.target.checked) {
            setTurns([newConversationTurn(projectedInput, projectedOutput)]);
          } else {
            setCaseText({ input: projectedInput, output: projectedOutput });
            setTurns([]);
          }
          setLocalError('');
        }} />
      {t('evaluation.datasetParity.configureTurns')}
    </label>}
    {conversationEnabled && <DatasetConversationFields turns={turns} onChange={setTurns} />}
  </ItemDialog>;
}

export function FieldEditor({ existing, busy, error, onClose, onSave }: {
  existing: DatasetField[]; busy: boolean; error?: string; onClose: () => void; onSave: (field: DatasetField) => void;
}) {
  const { t } = useI18n();
  const [localError, setLocalError] = useState('');
  const [label, setLabel] = useState('');
  const [type, setType] = useState<DatasetField['type']>('text');
  const catalogKey = evaluatorCatalogFieldKeyFromLabel(label);
  return <ItemDialog title={t('evaluation.datasetParity.addField')} busy={busy} error={localError || error} onClose={onClose}
    submitLabel={t('evaluation.datasetParity.addFieldConfirm')}
    onSubmit={event => {
      event.preventDefault();
      const cleanLabel = label.trim();
      if (!cleanLabel || existing.some(field => field.label.trim().toLowerCase() === cleanLabel.toLowerCase())) {
        setLocalError(t('evaluation.datasetParity.uniqueFieldLabel') + ' · WEB_DATASET_FIELD_LABEL');
        return;
      }
      if (catalogKey && existing.some(field => field.key === catalogKey)) {
        setLocalError(t('evaluation.datasetParity.catalogFieldExists', { key: catalogKey }) + ' · WEB_DATASET_FIELD_KEY');
        return;
      }
      let index = 1;
      while (existing.some(field => field.key === 'custom_field_' + index)) index++;
      onSave({ key: catalogKey ?? 'custom_field_' + index, label: cleanLabel,
        type: catalogKey ? 'json' : type });
    }}>
    <label className="block text-sm">{t('evaluation.datasetParity.fieldName')}
      <Input name="label" data-initial-focus required maxLength={80} value={label}
        placeholder={t('evaluation.datasetParity.catalogFieldExample')}
        onChange={event => { setLabel(event.target.value); setLocalError(''); }} />
    </label>
    <label className="block text-sm">{t('evaluation.datasetParity.fieldType')}
      <ChoiceSelect label={t('evaluation.datasetParity.fieldType')} className="mt-1 w-full" name="type" value={catalogKey ? 'json' : type}
        disabled={Boolean(catalogKey)}
        onValueChange={nextValue => setType(nextValue as DatasetField['type'])}>
      {(['text', 'number', 'boolean', 'json'] as const).map(type => <option key={type} value={type}>{t('evaluation.datasetParity.fieldType.' + type)}</option>)}
    </ChoiceSelect></label>
    {catalogKey && <p className="text-xs text-foreground-secondary">{t('evaluation.datasetParity.catalogFieldRecognition', { key: catalogKey })}</p>}
  </ItemDialog>;
}

export function BatchCaseImport({ kind, generated, busy, error, onClose, onImport }: {
  kind?: 'ideal_output' | 'trajectory' | 'reliability'; generated?: boolean; busy: boolean; error?: string; onClose: () => void; onImport: (data: ReturnType<typeof parseDatasetCases>) => void;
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
          const content = method === 'file' && file ? await file.text() : text;
          const result = generated ? parseGeneratedDatasetCases(content) : parseDatasetCases(content, method === 'file' ? file?.name : undefined, kind);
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
        <span className={styles.dropZoneIcon} aria-hidden="true"><Upload size={22} /></span>
        <span className={styles.dropZoneTitle}>{file?.name ?? t('evaluation.datasetParity.dropOrUpload')}</span>
        <input type="file" className="sr-only" accept=".csv,.json,application/json,text/csv"
          onChange={event => setFile(event.currentTarget.files?.[0])} />
      </label>}
  </ItemDialog>;
}

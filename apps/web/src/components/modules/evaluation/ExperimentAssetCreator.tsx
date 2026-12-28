'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/shared/ui/dialog';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type DatasetDraft, type DatasetVersion } from '@/lib/api/modules/evaluation/evaluation';
import { createOptimizationClient, type OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import { createWorkbenchEvaluationApi, type WorkbenchAsset } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { uploadedDatasetFields } from '@/lib/modules/evaluation/dataset-presentation';
import { assetFields, fieldAliases, importRows, mapCaseFields, triggerDatasetName, type FieldMapping, type ImportRow } from '@/lib/modules/evaluation/experiment-flow';
import { errorMessage } from '@/lib/shared/errors/api-request';

const api = createEvaluationClient();
const skills = createOptimizationClient();
const workbench = createWorkbenchEvaluationApi();
const k = 'evaluation.flow.';
export const datasetSources = ['ideal_output','trajectory','reliability','trigger','file'] as const;
export type DatasetSource = typeof datasetSources[number];

export function SkillChoice({ projectId, value, onChange, optional, disabled, onDisabledChange }: {
  projectId: string; value?: WorkbenchAsset; onChange(value?: WorkbenchAsset): void; optional?: boolean;
  disabled?: boolean; onDisabledChange?(value: boolean): void;
}) {
  const { t } = useI18n();
  const inputId = useId();
  const versionId = useId();
  const [search, setSearch] = useState<{ query: string; page: number }>();
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<OptimizationSkill[]>([]);
  const [selected, setSelected] = useState<OptimizationSkill>();
  const [nextPage, setNextPage] = useState<number>();
  const [error, setError] = useState('');
  const skill = selected?.name === value?.name ? selected : undefined;
  const label = t(k + (optional ? 'skills' : 'skillLabel'));
  const showVersion = !optional || !!value;
  // A copied experiment may refer to a Skill outside the first page of results.
  const restoreName = !search && !skill ? value?.name : undefined;
  useEffect(() => {
    if (!search && !restoreName) return;
    const request = new AbortController();
    const page = search?.page ?? 1;
    const query = search?.query.trim() ?? restoreName;
    const timer = setTimeout(() => {
      skills.listSkills(projectId, request.signal, undefined, { pageSize: 25, page, search: query }).then(data => {
        if (request.signal.aborted) return;
        if (restoreName) {
          setSelected(data.items.find(item => item.name === restoreName));
        } else {
          setOptions(previous => page === 1 ? data.items : [...previous, ...data.items]);
          setNextPage(page < (data.pages ?? 1) || data.nextCursor ? page + 1 : undefined);
        }
        setError('');
      }).catch(err => { if (!request.signal.aborted) setError(errorMessage(err)); })
        .finally(() => { if (!request.signal.aborted) setLoading(false); });
    }, search?.query && page === 1 ? 220 : 0);
    return () => { clearTimeout(timer); request.abort(); };
  }, [projectId, search, restoreName]);

  function resetSearch(query?: string) {
    setSearch(query === undefined ? undefined : { query, page: 1 });
    setLoading(query !== undefined);
    setOptions([]);
    setNextPage(undefined);
    setError('');
  }
  function choose(row?: OptimizationSkill) {
    resetSearch();
    setSelected(row);
    if (row && row.name === value?.name) return;
    onDisabledChange?.(false);
    onChange(row && { name: row.name, version: row.activeVersion });
  }
  return <div className="space-y-2">
    <div className={'grid items-end gap-3 ' + (optional ? 'sm:grid-cols-2' : 'sm:grid-cols-[minmax(0,2fr)_minmax(120px,1fr)]')}>
      <div className="grid min-w-0 gap-1">
        <label htmlFor={inputId}>{label}</label>
        <ChoiceSelect id={inputId} className="w-full" label={label}
          value={value?.name ?? ''} displayValue={value?.name} placeholder={t(k + (optional ? 'noSkill' : 'skillPicker'))}
          onOpenChange={open => resetSearch(open ? '' : undefined)}
          onSearch={resetSearch} searchPlaceholder={t(k + 'skillSearch')} loading={loading}
          emptyText={error || t(k + 'skillEmpty')}
          onLoadMore={search && nextPage && !loading ? () => {
            setError('');
            setLoading(true);
            setSearch({ ...search, page: nextPage });
          } : undefined}
          clearLabel={t(k + 'clearSkill')} onClear={() => choose()}
          onValueChange={name => choose(options.find(row => row.name === name))}
          options={[
            ...(optional && !search?.query.trim() ? [{ value: '', label: t(k + 'noSkill') }] : []),
            ...options.map(row => ({
              value: row.name, label: row.name, description: row.description,
              detail: 'v' + (row.name === value?.name ? value.version : row.activeVersion),
            })),
          ]} />
      </div>
      {showVersion && <div className="grid min-w-0 gap-1">
        <label htmlFor={versionId}>{t(k + 'skillVersion')}</label>
        <ChoiceSelect id={versionId} label={t(k + 'skillVersion')} className="w-full"
          disabled={!value} value={disabled ? 'off' : value?.version ?? ''} onValueChange={next => {
            const off = next === 'off';
            onDisabledChange?.(off);
            if (value && !off) onChange({ ...value, version: Number(next) });
          }}>
          {value && !skill?.versions.some(v => v.version === value.version) && <option value={value.version}>v{value.version}</option>}
          {skill?.versions.map(v => <option key={v.version} value={v.version}>v{v.version}</option>)}
          {onDisabledChange && value && <option value="off">{t(k + 'disableSkill')}</option>}
        </ChoiceSelect>
      </div>}
    </div>
    {disabled && <p className="text-xs text-foreground-secondary">{t(k + 'disabledSkillHint')}</p>}
    {!disabled && skill?.description && <p className="line-clamp-2 text-xs text-foreground-muted">{skill.description}</p>}
    {error && <p role="alert" className="text-xs text-error">{error}</p>}
  </div>;
}

export function ExperimentAssetCreator({ projectId, source, onClose, onSaved, initialSkill }: {
  projectId: string; source: DatasetSource; onClose(): void; onSaved(item: DatasetVersion): void; initialSkill?: WorkbenchAsset;
}) {
  const { t } = useI18n();
  const [name, setName] = useState<string>();
  const [createdAt] = useState(() => new Date());
  const [description, setDescription] = useState('');
  const [skill, setSkill] = useState(initialSkill);
  const [kind, setKind] = useState<NonNullable<DatasetDraft['datasetKind']>>(source === 'trajectory' || source === 'reliability' ? source : 'ideal_output');
  const trigger = source === 'trigger';
  const [method, setMethod] = useState<'auto' | 'manual' | 'file'>(trigger ? 'auto' : source === 'file' ? 'file' : 'manual');
  const displayName = name ?? (trigger && method === 'auto' && skill ? triggerDatasetName(skill.name, createdAt, skill.version) : '');
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [manual, setManual] = useState<ImportRow[]>(trigger ? [{input:'',should_trigger:true},{input:'',should_trigger:false}] : [{input:''}]);
  const [mapping, setMapping] = useState<FieldMapping>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const typeId = useId();
  const pipeline = useRef<AbortController>(undefined);
  const retry = useRef<{ key: string; signature: string }>(undefined);
  useEffect(() => () => pipeline.current?.abort(), []);
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].filter(key => key !== 'values');
  async function chooseFile(file?: File) {
    if (!file) return;
    setError('');
    setRows([]);
    setBusy(true);
    try {
      const data = importRows(await file.text(), file.name);
      const initial = assetFields(data);
      if (!trigger) delete initial.should_trigger;
      setMapping(trigger ? { id: initial.id, input: initial.input, should_trigger: initial.should_trigger } : initial);
      setRows(data);
      setName(previous => previous || file.name.replace(/\.[^.]+$/, '').slice(0, 50));
      if (source === 'file' && initial.trajectory) setKind('trajectory');
    } catch { setError(t(k + 'fileError')); }
    finally { setBusy(false); }
  }
  function update(index: number, data: ImportRow) {
    setManual(values => values.map((item,i) => i === index ? { ...item, ...data } : item));
  }
  async function submit() {
    if (pipeline.current || busy) return;
    setError('');
    if (trigger && !skill) return setError(t(k + 'chooseSkill'));
    const auto = trigger && method === 'auto';
    const draft: DatasetDraft = {name:displayName.trim(), description:description.trim(), datasetKind:kind};
    if (!draft.name) return setError(t('evaluation.datasetParity.nameRequired'));
    if (!auto) {
      if (method === 'file' && !rows.length) return setError(t(k + 'fileError'));
      const data = method === 'manual' ? manual.filter(item => String(item.input ?? '').trim()) : rows;
      try {
        const fields = method === 'manual' ? assetFields(data) : mapping;
        if (trigger && !fields.should_trigger) return setError(t(k + 'triggerRequired'));
        const cases = mapCaseFields(data, fields);
        if (trigger) {
          if (!cases.some(c => c.values.should_trigger === true) || !cases.some(c => c.values.should_trigger === false)) {
            return setError(t(k + 'triggerRequired'));
          }
          draft.tags = ['skill-trigger', 'skill-version:' + skill!.version];
          draft.targetSkill = skill!.name;
          cases.forEach(c => { c.expectedOutput = c.values.should_trigger ? 'trigger' : 'skip'; });
        }
        draft.cases = cases;
        draft.fields = uploadedDatasetFields(cases);
      } catch (err) {
        const reason = (err as Error).message;
        return setError(reason === 'duplicate' ? t(k + 'duplicate') : t(k + 'badRow', { n: reason }));
      }
    }
    const request = pipeline.current = new AbortController();
    const signature = JSON.stringify(auto ? [skill!.name, skill!.version, draft.name] : draft);
    if (retry.current?.signature !== signature) retry.current = { key:requestUuid(), signature };
    const key = retry.current.key;
    setBusy(true);
    try {
      if (auto) {
        const result = await workbench.generateTriggerDataset(projectId, skill!.name, undefined, key, request.signal, draft.name, skill!.version);
        const saved = await api.get(projectId, result.id, result.revision, request.signal);
        if (!request.signal.aborted) onSaved(saved);
      } else {
        const saved = await api.create(projectId, draft, key, request.signal);
        if (!request.signal.aborted) onSaved(saved);
      }
    } catch (err) {
      if (!request.signal.aborted) setError(errorMessage(err));
    } finally {
      pipeline.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] max-w-3xl gap-3 overflow-y-auto">
      <DialogTitle>{t(k + 'newDataset')} · {t(k + source)}</DialogTitle>
      <DialogDescription>{t(k + (trigger ? 'triggerHelp' : 'standard'))}</DialogDescription>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 text-xs">
        <div className="flex flex-wrap gap-2">
          <label className="grow">{t(trigger ? k + 'triggerDatasetName' : 'evaluation.datasetWorkspace.name')} *
            <Input value={displayName} maxLength={50} className="mt-1" onChange={e => setName(e.target.value)} /></label>
          {source === 'file' && <div className="min-w-40 space-y-1">
            <label htmlFor={typeId}>{t(k + 'type')}</label>
            <ChoiceSelect id={typeId} label={t(k + 'type')} className="w-full" value={kind}
              onValueChange={next => setKind(next as typeof kind)}>
              {datasetSources.slice(0,3).map(item => <option key={item} value={item}>{t(k + item)}</option>)}
            </ChoiceSelect>
          </div>}
        </div>
        {trigger && <SkillChoice projectId={projectId} value={skill} onChange={setSkill} />}
        <div className="flex flex-wrap gap-2">
          {(['auto','manual','file'] as const).filter(id => trigger || id !== 'auto').map(id =>
            <Button key={id} type="button" size="sm" variant={id === method ? 'default' : 'outline'} aria-pressed={method === id}
              onClick={() => { setMethod(id); setError(''); }}>{t(k + id)}</Button>)}
        </div>
        {method !== 'auto' && <>
          <label>{t('evaluation.datasetParity.description')}
            <Input className="mt-1" value={description} maxLength={200} onChange={e => setDescription(e.target.value)} /></label>
        </>}
        {method === 'file' && <>
          <label className="rounded-lg border border-dashed border-primary-border bg-background-secondary p-3">
            {t(k + 'upload')}<Input className="mt-2" type="file" accept=".json,.csv,.jsonl" onChange={e => void chooseFile(e.target.files?.[0])} />
          </label>
          {rows.length > 0 && <div className="grid gap-2">
            <h3 className="font-semibold">{t(k + 'mapping', { count:rows.length })}</h3>
            {(Object.keys(fieldAliases) as (keyof FieldMapping)[]).filter(key => trigger ? ['id','input','should_trigger'].includes(key) : key !== 'should_trigger')
              .map(key => <div key={key} className="grid grid-cols-[100px_minmax(0,1fr)_minmax(0,1fr)] items-center gap-3">
                <label htmlFor={'map-' + key}>{t(k + (key === 'trajectory' ? 'trace' : key))}</label>
                <ChoiceSelect id={'map-' + key} className="w-full" label={t(k + (key === 'trajectory' ? 'trace' : key))}
                  value={mapping[key] ?? ''} onValueChange={column => setMapping({...mapping, [key]:column})}>
                  <option value="">{t(k + (key === 'id' ? 'generateIds' : 'skip'))}</option>
                  {columns.map(column => <option key={column} value={column}>{column}</option>)}
                </ChoiceSelect>
                <span className="truncate text-foreground-secondary">{String(rows[0][mapping[key] ?? ''] ?? '-')}</span>
              </div>)}
          </div>}
        </>}
        {method === 'manual' && (kind === 'reliability' ? <p>{t(k + 'faultNote')}</p> : <>
          <div className="grid gap-2">
            {manual.map((item, index) => <div key={index} className="grid grid-cols-[18px_1fr_1fr_32px] items-center gap-2">
              <span>{index + 1}</span>
              <Input aria-label={t(k + 'input') + ' ' + (index+1)} placeholder={t(k + 'input')} value={String(item.input)}
                onChange={e => update(index,{input:e.target.value})} />
              {trigger ? <ChoiceSelect className="w-full" label={t(k + 'should_trigger') + ' ' + (index+1)}
                value={String(item.should_trigger)} onValueChange={next => update(index,{should_trigger:next === 'true'})}>
                <option value="true">{t(k + 'yesTrigger')}</option><option value="false">{t(k + 'noTrigger')}</option>
              </ChoiceSelect> : <Input aria-label={t(k + 'expectedOutput') + ' ' + (index+1)} placeholder={t(k + 'expectedOutput')}
                  value={String(item.expectedOutput ?? '')} onChange={e => update(index,{expectedOutput:e.target.value})} />}
              <Button type="button" variant="ghost" size="sm" disabled={manual.length === 1} aria-label={t('common.delete') + ' ' + (index+1)}
                onClick={() => setManual(rows => rows.filter((_,i) => i !== index))}>×</Button>
              {kind === 'trajectory' && <Input className="col-span-2 col-start-2" aria-label={t(k + 'trace') + ' ' + (index+1)}
                placeholder={t(k + 'trace')} value={String(item.trajectory ?? '')} onChange={e => update(index,{trajectory:e.target.value})} />}
            </div>)}
          </div>
          <button type="button" className="justify-self-start text-primary" onClick={() => setManual(rows => [...rows,{input:'',...(trigger && {should_trigger:true})}])}>
            + {t(k + 'addCase')}</button>
        </>)}
      </fieldset>
      {error && <p role="alert" className="break-words text-xs text-error">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => void submit()}>{t(busy ? 'common.loading' : method === 'auto' ? k + 'generate' : 'common.save')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

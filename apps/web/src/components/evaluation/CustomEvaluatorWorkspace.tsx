'use client';

import { ArrowLeft, Grid2X2, List, Plus, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import {
  createCustomEvaluatorApi, evaluatorVariables,
  type CustomEvaluator, type EvaluatorSkill, type EvaluatorVersionView,
} from '@/lib/api/custom-evaluators';
import type { OptimizationSkill } from '@/lib/api/optimization';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import { requestUuid } from '@/lib/client/request-uuid';
import { useI18n } from '@/i18n/provider';
import { EVALUATORS_PER_PAGE, EvaluatorPagination } from './EvaluatorPagination';
import promptStyles from './EvaluatorPrompt.module.css';

const api = createCustomEvaluatorApi();
const optimization = createSkillLibraryClient();
const field = 'w-full rounded-md border border-border bg-background p-2 text-sm';
const cardClass = 'space-y-3 rounded-md border border-border p-4 text-sm';
const base = '/metrics/evaluators/';
const copy = 'evaluation.customEvaluatorWorkspace.';
const tagClass = 'rounded border border-primary-subtle-border bg-primary-subtle px-[7px] py-0.5 text-[11px] text-primary';
const actionClass = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50';
const promptVariables = (prompt: string) =>
  new Set([...prompt.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map(match => match[1]));

function useWrite() {
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => controller.current?.abort(), []);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    setBusy(true);
    setError('');
    try {
      await action(pending.signal);
    } catch (failure) {
      if (!pending.signal.aborted) setError(errorMessage(failure));
    } finally {
      controller.current = null;
      if (!pending.signal.aborted) setBusy(false);
    }
  }
  return { busy, error, run };
}

function EvaluatorSkills({ projectId, evaluatorId, version, skills, disabled, onChange }: {
  projectId: string;
  evaluatorId?: string;
  version?: string;
  skills: EvaluatorSkill[];
  disabled: boolean;
  onChange: (skills: EvaluatorSkill[]) => void;
}) {
  const { t } = useI18n();
  const request = useWrite();
  const [library, setLibrary] = useState<OptimizationSkill[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [selectedVersion, setSelectedVersion] = useState('');
  const [preview, setPreview] = useState<{ skill: EvaluatorSkill; paths: string[]; path?: string; text?: string }>();
  const [error, setError] = useState('');

  const skillKey = (item: OptimizationSkill) => JSON.stringify([item.sourceOwner, item.name]);
  const entry = library.find(item => skillKey(item) === selected);
  function add(skill: EvaluatorSkill) {
    if (skills.some(item => item.name === skill.name) || skills.length >= 8) {
      setError(t('evaluation.customEvaluatorWorkspace.linkUpToSkillsWithDistinct') + ' · WEB_EVALUATOR_SKILL_LIMIT');
      return false;
    }
    onChange([...skills, skill]);
    return true;
  }

  async function read(skill: EvaluatorSkill, signal: AbortSignal, path?: string) {
    if (skill.kind === 'library') {
      if (skill.sourceOwner === undefined && !path) {
        const detail = await optimization.getVersion(projectId, skill.name, skill.version, signal);
        if (!signal.aborted) setPreview({ skill, paths: ['SKILL.md', ...detail.files.filter(name => name !== 'SKILL.md')], path: 'SKILL.md', text: detail.content });
        return;
      }
      const detail = !path && skill.sourceOwner !== undefined
        ? await optimization.getSkill(projectId, skill.name, signal, { sourceOwner: skill.sourceOwner, previewVersion: skill.version })
        : undefined;
      const file = await optimization.getFile(projectId, skill.name, skill.version, path ?? 'SKILL.md', signal, skill.sourceOwner);
      if (!signal.aborted) {
        const text = file.isText ? file.content : t('evaluation.customEvaluatorWorkspace.binaryFile');
        if (detail) setPreview({ skill, paths: detail.files?.map(item => item.path) ?? [], path: 'SKILL.md', text });
        else setPreview(previous => previous ? { ...previous, path, text } : previous);
      }
      return;
    }
    if (skill.kind === 'snapshot' && !evaluatorId) throw new Error(t('evaluation.customEvaluatorWorkspace.missingEvaluatorId') + ' · WEB_EVALUATOR_SKILL_SCOPE');
    const files = skill.kind === 'local'
      ? await api.importFiles(projectId, skill.importToken, path, signal)
      : await api.savedFiles(projectId, evaluatorId!, skill.name, version, path, signal);
    if (signal.aborted) return;
    setPreview({ skill, paths: files.files.map(file => file.path), path,
      text: files.file ? files.file.isText ? files.file.content ?? '' : t('evaluation.customEvaluatorWorkspace.binaryFile') : undefined });
  }

  function loadMore(next?: string) {
    void request.run(async signal => {
      const response = await optimization.listSkills(projectId, signal, next);
      if (signal.aborted) return;
      setLibrary(previous => next ? [...previous, ...response.items] : response.items);
      setCursor(response.nextCursor);
      setLibraryOpen(true);
    });
  }

  return <section className={cardClass}>
    <h3 className="font-medium">{t('evaluation.customEvaluatorWorkspace.linkSkills')}</h3>
    <ul className="space-y-2">
      {skills.map(skill => <li key={skill.name} className="flex flex-wrap items-center gap-2">
        <span>{skill.name}{skill.kind === 'library' ? ` · v${skill.version}` : ''}</span>
        <Button type="button" variant="outline" size="sm" disabled={request.busy}
          onClick={() => void request.run(signal => read(skill, signal))}>{t('evaluation.customEvaluatorWorkspace.previewFiles')}</Button>
        {!disabled && <Button type="button" variant="outline" size="sm" disabled={request.busy}
          onClick={() => { onChange(skills.filter(item => item.name !== skill.name)); setPreview(undefined); }}>{t('evaluation.customEvaluatorWorkspace.remove')}</Button>}
      </li>)}
    </ul>
    {!disabled && <>
      <Button type="button" variant="outline" size="sm" disabled={request.busy} onClick={() => loadMore()}>{t('evaluation.customEvaluatorWorkspace.selectFromTheSkillLibrary')}</Button>
      {libraryOpen && <div className="grid gap-2 sm:grid-cols-2">
        <label>Skill<select className={field} value={selected} onChange={event => { setSelected(event.target.value); setSelectedVersion(''); }}>
          <option value="">{t('evaluation.customEvaluatorWorkspace.selectASkill')}</option>{library.map(item => <option key={skillKey(item)} value={skillKey(item)}>
            {item.name}{item.sourceOwner ? ` · ${item.sourceOwner}` : ''}
          </option>)}
        </select></label>
        <label>{t('common.version')}<select className={field} value={selectedVersion} onChange={event => setSelectedVersion(event.target.value)}>
          <option value="">{t('evaluation.customEvaluatorWorkspace.selectAVersion')}</option>{entry?.versions.map(item => <option key={item.version} value={item.version}>{item.version}</option>)}
        </select></label>
        <Button type="button" size="sm" disabled={!entry || !selectedVersion || request.busy}
          onClick={() => {
            if (entry && add({ kind: 'library', name: entry.name, version: Number(selectedVersion), sourceOwner: entry.sourceOwner })) { setSelected(''); setSelectedVersion(''); }
          }}>{t('evaluation.customEvaluatorWorkspace.linkThisVersion')}</Button>
        {cursor && <Button type="button" variant="outline" size="sm" disabled={request.busy} onClick={() => loadMore(cursor)}>{t('evaluation.customEvaluatorWorkspace.loadMore')}</Button>}
      </div>}
      <label className="block">{t('evaluation.customEvaluatorWorkspace.importSkillFolder')}
        <Input type="file" multiple {...{ webkitdirectory: '' }} disabled={request.busy} onChange={event => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (!files.length) return;
          const root = files[0].webkitRelativePath.split('/')[0];
          const valid = root && files.length <= 256 && files.reduce((sum, file) => sum + file.size, 0) <= 10 * 1024 ** 2 &&
            files.every(file => file.webkitRelativePath.startsWith(root + '/')) &&
            files.some(file => file.webkitRelativePath === root + '/SKILL.md');
          if (!valid) {
            setError(t('evaluation.customEvaluatorWorkspace.selectASingleFolderContainingSkill') + ' · WEB_EVALUATOR_SKILL_INPUT');
            return;
          }
          setError('');
          void request.run(async signal => {
            const result = await api.importSkill(projectId, files, signal);
            if (!signal.aborted && add({ kind: 'local', name: result.name, importToken: result.importToken })) {
              setPreview({ skill: { kind: 'local', name: result.name, importToken: result.importToken }, paths: result.files.map(file => file.path) });
            }
          });
        }} />
      </label>
    </>}
    {preview && <div className="space-y-2">
      <label className="block">{t('evaluation.customEvaluatorWorkspace.file')}<select className={field} value={preview.path ?? ''} disabled={request.busy} onChange={event => {
        const path = event.target.value;
        if (path) void request.run(signal => read(preview.skill, signal, path));
      }}>
        <option value="">{t('evaluation.customEvaluatorWorkspace.selectFile')}</option>
        {preview.paths.map(path => <option key={path} value={path}>{path}</option>)}
      </select></label>
      {preview.text !== undefined && <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-background-secondary p-2 text-xs">{preview.text}</pre>}
    </div>}
    {(error || request.error) && <p role="alert" className="text-error">{error || request.error}</p>}
  </section>;
}

function EvaluatorEditor({ projectId, initial, editing, version, readOnly = false, onCancel, onSave }: {
  projectId: string;
  initial: CustomEvaluator;
  editing: boolean;
  version?: string;
  readOnly?: boolean;
  onCancel?: () => void;
  onSave: (evaluator: CustomEvaluator, note: string, signal: AbortSignal) => Promise<void>;
}) {
  const { t } = useI18n();
  const request = useWrite();
  const [draft, setDraft] = useState(initial);
  const [note, setNote] = useState('');
  const [inputError, setInputError] = useState('');
  const nameHint = useId();
  const systemPrompt = useRef<HTMLTextAreaElement>(null);
  const llm = draft.llmConfig;
  const code = draft.codeConfig;
  const points = draft.pointsDef ?? [];
  const variables = promptVariables(llm?.systemPrompt ?? '');
  const usedVariables = evaluatorVariables.filter(name => variables.has(name));
  const nameLength = 64;

  function insertVariable(name: typeof evaluatorVariables[number]) {
    if (!llm) return;
    const token = '{{' + name + '}}';
    const editor = systemPrompt.current;
    const start = editor?.selectionStart ?? llm.systemPrompt.length;
    const end = editor?.selectionEnd ?? start;
    setDraft({ ...draft, llmConfig: { ...llm, systemPrompt: llm.systemPrompt.slice(0, start) + token + llm.systemPrompt.slice(end) } });
    requestAnimationFrame(() => {
      editor?.focus();
      editor?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return <form className={editing ? cardClass : 'space-y-7 text-sm'} onSubmit={event => {
    event.preventDefault();
    if (readOnly) return;
    const name = draft.name.trim();
    if (!/^[A-Za-z][A-Za-z0-9_-]{1,63}$/.test(name)) {
      setInputError(t('evaluation.customEvaluatorWorkspace.useLettersDigitsUnderscoresOrHyphens') + ' · WEB_EVALUATOR_NAME');
      return;
    }
    const prompt = llm?.systemPrompt.trim();
    const forbidden = [...(prompt ?? '').matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].find(match =>
      !evaluatorVariables.some(variable => variable === match[1]));
    if ((draft.evaluatorType === 'LLM' && !prompt) || forbidden || (draft.evaluatorType === 'Code' && !code?.sourceCode.trim())) {
      setInputError(forbidden ? t('evaluation.customEvaluatorWorkspace.variableIsNotSupported', { value1: forbidden[1] }) + ' · WEB_EVALUATOR_PROMPT' : t('evaluation.customEvaluatorWorkspace.enterAPromptOrEvaluationCode') + ' · WEB_EVALUATOR_PROMPT');
      return;
    }
    setInputError('');
    void request.run(signal => onSave({
      ...draft, name, description: draft.description.trim(),
      ...(llm && { llmConfig: { ...llm, systemPrompt: prompt! } }),
      ...(code && { codeConfig: { ...code, sourceCode: code.sourceCode.trim(), scoreMode: code.scoreMode === '0-1' ? '0-100' : code.scoreMode } }),
      pointsDef: points.flatMap(point => point.label.trim() ? [{ label: point.label.trim(), note: point.note?.trim() }] : []),
    }, note.trim(), signal));
  }}>
    <fieldset disabled={readOnly || request.busy} className={editing ? 'space-y-3' : 'space-y-7'}>
      {editing ? <div className="space-y-3">
        <label className="block">{t(copy + 'name')}<Input value={draft.name} maxLength={nameLength} required onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label className="block">{t(copy + 'description')}<Input value={draft.description} maxLength={200} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
        <label className="block">{t(copy + 'category')}<select className={field} value={draft.category} disabled
          onChange={event => setDraft({ ...draft, category: event.target.value === 'traj' ? 'traj' : 'res' })}>
          <option value="res">{t(copy + 'resultEvaluation')}</option><option value="traj">{t(copy + 'trajectoryEvaluation')}</option>
        </select></label>
      </div> : <section className="space-y-3.5">
        <h3 className="ai-section-title">{t(copy + 'basicInformation')}</h3>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameHint + '-name'} className="text-xs font-semibold">
            <span className="text-error" aria-hidden="true">*</span> {t(copy + 'name')}
          </label>
          <Input id={nameHint + '-name'} className="rounded-lg border-[var(--input-border)] bg-[var(--input-bg)] text-[13px]" required
            aria-describedby={nameHint} placeholder="custom_eval_agent" value={draft.name} maxLength={nameLength}
            onChange={event => setDraft({ ...draft, name: event.target.value })} />
          <span id={nameHint} className="text-[11px] text-foreground-muted">{t(copy + 'useLettersDigitsUnderscoresOrHyphens')}</span>
          <span className="self-end text-[11px] text-foreground-muted">{draft.name.length}/{nameLength}</span>
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-semibold"><span className="text-error" aria-hidden="true">*</span> {t(copy + 'category')}</legend>
          <div className="flex flex-wrap gap-2">
            {(['res', 'traj'] as const).map(category => <label key={category}>
              <input className="peer sr-only" name="evaluator-category" type="radio" value={category} checked={draft.category === category}
                onChange={() => setDraft({ ...draft, category })} />
              <span className="flex min-h-[34px] cursor-pointer items-center rounded-lg border border-border px-[18px] text-[13px] text-foreground-secondary peer-checked:border-primary-subtle-border peer-checked:bg-primary-subtle peer-checked:font-semibold peer-checked:text-primary peer-focus-visible:outline-2 peer-focus-visible:outline-primary">
                {t(copy + (category === 'res' ? 'categoryResult' : 'categoryTrajectory'))}
              </span>
            </label>)}
          </div>
          <p className="text-[11px] text-foreground-muted">{t(copy + 'categoryHelp')}</p>
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameHint + '-description'} className="text-xs font-semibold">{t(copy + 'descriptionField')}</label>
          <textarea id={nameHint + '-description'} className="rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2.5 text-[13px]" rows={3}
            placeholder={t(copy + 'descriptionPlaceholder')} value={draft.description} maxLength={200}
            onChange={event => setDraft({ ...draft, description: event.target.value })} />
          <span className="self-end text-[11px] text-foreground-muted">{draft.description.length}/200</span>
        </div>
      </section>}
      {llm && <section className="space-y-3.5">
        {!editing && <h3 className="ai-section-title">{t(copy + 'configuration')}</h3>}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameHint + '-prompt'} className="text-xs font-semibold">
            {!editing && <><span className="text-error" aria-hidden="true">*</span>{' '}</>}
            {t(copy + (editing ? 'systemPrompt' : 'evaluationPrompt'))}
          </label>
          <div className="flex flex-wrap gap-1.5" aria-label={t(copy + 'availablePromptVariables')}>
            {evaluatorVariables.map(name => <button type="button" key={name}
              className={'ai-btn-s font-mono ' + actionClass} onClick={() => insertVariable(name)}>
              {'{{' + name + '}}'}{!editing && <span className="ml-1 font-sans">{t(copy + 'variable_' + name)}</span>}
            </button>)}
          </div>
          <textarea id={nameHint + '-prompt'} ref={systemPrompt}
            className={editing ? field : 'rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] p-3 font-mono text-[13px] leading-relaxed'}
            rows={editing ? 8 : 12} required value={llm.systemPrompt} placeholder={editing ? undefined : t(copy + 'promptPlaceholder')}
            onChange={event => setDraft({ ...draft, llmConfig: { ...llm, systemPrompt: event.target.value } })} />
          {!editing && <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-foreground-muted">
            <span>{t(copy + 'usedVariables', { variables: usedVariables.map(name => '{{' + name + '}}').join(t('evaluation.shared.listSeparator')) ||
              t('evaluation.evaluatorDetail.none') })}</span>
            {variables.has('reference_output') && <span className={tagClass}>{t(copy + 'requiresReference')}</span>}
            {variables.has('dataset_input') && <span className={tagClass}>{t(copy + 'requiresDatasetInput')}</span>}
          </div>}
        </div>
        {(editing || llm.userPrompt !== undefined) && <div className="grid gap-2">
          <h3 className="text-xs font-semibold">{t('evaluation.customEvaluatorWorkspace.userPrompt')}</h3>
          {llm.userPrompt !== undefined ? <div className={promptStyles.promptCard}>
            <div className={promptStyles.promptCardHeader}>
              <span className={promptStyles.promptCardTitle}>{t('evaluation.customEvaluatorWorkspace.userRole')}</span>
              <button className={promptStyles.promptCardAction} type="button" onClick={() => setDraft({
                ...draft, llmConfig: { ...llm, userPrompt: undefined },
              })}>{t('evaluation.customEvaluatorWorkspace.clearUserPrompt')}</button>
            </div>
            <textarea className={promptStyles.promptCardTextarea} spellCheck={false} aria-label={t('evaluation.customEvaluatorWorkspace.userPrompt')}
              placeholder={t('evaluation.customEvaluatorWorkspace.optionalUserPrompt')} value={llm.userPrompt}
              onChange={event => setDraft({ ...draft, llmConfig: { ...llm, userPrompt: event.target.value } })} />
          </div> : !readOnly && <button type="button" className={promptStyles.promptAddBtn} onClick={() => setDraft({
            ...draft, llmConfig: { ...llm, userPrompt: '' },
          })}>+ {t('evaluation.customEvaluatorWorkspace.addUserPrompt')}</button>}
        </div>}
        <section className="space-y-2">
          <h4 className="text-xs font-semibold">{t(copy + (editing ? 'scoringCriteria' : 'optionalScoringCriteria'))}</h4>
          {points.map((point, index) => <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]" key={index}>
            <Input aria-label={t('evaluation.customEvaluatorWorkspace.criterion', { value1: index + 1 })} value={point.label} onChange={event =>
              setDraft({ ...draft, pointsDef: points.map((item, row) => row === index ? { ...item, label: event.target.value } : item) })} />
            <Input aria-label={t('evaluation.customEvaluatorWorkspace.criterionDescription', { value1: index + 1 })} value={point.note ?? ''} onChange={event =>
              setDraft({ ...draft, pointsDef: points.map((item, row) => row === index ? { ...item, note: event.target.value } : item) })} />
            <Button type="button" size="sm" variant="outline" onClick={() =>
              setDraft({ ...draft, pointsDef: points.filter((_, row) => row !== index) })}>{t('evaluation.customEvaluatorWorkspace.remove')}</Button>
          </div>)}
          <button type="button" className={'ai-btn-s ' + actionClass} onClick={() => setDraft({ ...draft, pointsDef: [...points, { label: '' }] })}>
            + {t(copy + 'addCriterion')}
          </button>
        </section>
      </section>}
      {code && <>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.programmingLanguage')}<select className={field} value={code.language} onChange={event =>
          setDraft({ ...draft, codeConfig: { ...code, language: event.target.value === 'python' ? 'python' : 'javascript' } })}>
          <option value="python">Python</option><option value="javascript">JavaScript</option>
        </select></label>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.scoringMethod')}<select className={field} value={code.scoreMode === 'pass-fail' ? 'pass-fail' : '0-100'} onChange={event =>
          setDraft({ ...draft, codeConfig: { ...code, scoreMode: event.target.value === 'pass-fail' ? 'pass-fail' : '0-100' } })}>
          <option value="0-100">0–100</option><option value="pass-fail">{t('evaluation.customEvaluatorWorkspace.passFail')}</option>
        </select></label>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.evaluationCode')}<textarea className={field + ' font-mono'} rows={12} spellCheck={false} required value={code.sourceCode}
          onChange={event => setDraft({ ...draft, codeConfig: { ...code, sourceCode: event.target.value } })} /></label>
      </>}
    </fieldset>
    {llm && <EvaluatorSkills projectId={projectId} evaluatorId={editing ? initial.id : undefined} version={version}
      skills={llm.skills ?? []} disabled={readOnly || request.busy} onChange={skills => setDraft({ ...draft, llmConfig: { ...llm, skills } })} />}
    {!editing && llm && <section className="space-y-2 rounded-lg border border-border bg-background-secondary p-3.5 text-[13px] text-foreground-secondary">
      <h3 className="ai-section-title">{t(copy + 'output')}</h3>
      <p>{t(copy + 'scoreHelp')}</p>
      <p>{t(copy + 'reasonHelp')}</p>
    </section>}
    {(inputError || request.error) && <p role="alert" className="text-error">{inputError || request.error}</p>}
    {!readOnly && <>
      {editing && <label className="block">{t('evaluation.customEvaluatorWorkspace.releaseNotes')}<Input value={note} maxLength={200} onChange={event => setNote(event.target.value)} /></label>}
      <div className={editing ? undefined : 'flex flex-wrap justify-end gap-2.5'}>
        {onCancel && <button className={'ai-btn-s ' + actionClass} type="button" onClick={onCancel} disabled={request.busy}>{t('common.cancel')}</button>}
        <button className={'ai-btn-p ' + actionClass} type="submit" disabled={request.busy}>
          {t(copy + (editing ? 'saveAndPublishNewVersion' : 'create'))}
        </button>
      </div>
    </>}
  </form>;
}

function CustomEvaluatorCard({ item, layout, deleting, onDelete }: {
  item: CustomEvaluator;
  layout: 'grid' | 'list';
  deleting: boolean;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const grid = layout === 'grid';
  const llm = item.llmConfig;
  const variables = promptVariables(llm?.systemPrompt ?? '');
  const tags = [
    t(copy + 'customTag'),
    item.evaluatorType === 'LLM' ? 'LLM Judge' : t(copy + 'codeTag'),
    t(copy + (item.category === 'traj' ? 'categoryTrajectory' : 'categoryResult')),
    ...(variables.has('reference_output') ? [t(copy + 'requiresReference')] : []),
    ...(variables.has('dataset_input') ? [t(copy + 'requiresDatasetInput')] : []),
  ];
  const badge = <span className={'ai-badge whitespace-nowrap ' + (item.evaluatorType === 'Code' ? 'ai-badge-b' : 'ai-badge-gr')}>
    {item.evaluatorType}
  </span>;
  const tagList = <div className="flex flex-wrap gap-1.5">{tags.map(tag => <span className={tagClass} key={tag}>{tag}</span>)}</div>;
  const scoreMode = item.codeConfig?.scoreMode;
  return <li className={'ai-card relative flex gap-3 ' + (grid ? 'min-h-44 flex-col p-4' : 'flex-wrap items-center px-3.5 py-3')}>
    <div className={grid ? 'flex items-start justify-between gap-2.5' : 'min-w-0 flex-1 basis-[200px]'}>
      <div className="min-w-0">
        <h3 className={grid ? 'text-[15.5px] font-semibold' : 'text-sm font-semibold'}>
          <Link className={'break-words after:absolute after:inset-0 hover:underline ' + actionClass}
            href={base + encodeURIComponent(item.id) + '?custom=1'}>{item.name}</Link>
        </h3>
        {item.description && <p className={grid ? 'mt-2 break-words text-[13px] leading-relaxed text-foreground-secondary' :
          'mt-1 break-words text-xs text-foreground-muted'}>{item.description}</p>}
        {grid && <p className="mt-1 text-[11px] text-foreground-muted">{t('evaluation.evaluatorLibrary.inspectHint')}</p>}
        {!grid && <div className="mt-1.5">{tagList}</div>}
      </div>
      {grid && badge}
    </div>
    {grid ? <>
      {tagList}
      <div className="mt-auto space-y-2">
        {!!llm?.skills?.length && <p className="text-xs text-foreground-muted">{t(copy + 'skillCount', { count: llm.skills.length })}</p>}
        <dl className="rounded-[7px] border border-border bg-background-secondary p-2">
          <dt className="mb-[3px] text-[11px] text-foreground-muted">{t(copy + 'scoreLabel')}</dt>
          <dd className="text-[13px] font-medium">{scoreMode === 'pass-fail' ? t(copy + 'passFail') : scoreMode ?? '0-100'}</dd>
        </dl>
      </div>
    </> : badge}
    <div className={grid ? 'flex justify-end' : undefined}>
      <button className={'ai-btn-s relative z-10 ' + actionClass} style={{ color: 'var(--error)' }} type="button" disabled={deleting}
        onClick={onDelete}>{t('common.delete')}</button>
    </div>
  </li>;
}

export function CustomEvaluatorCatalog({ projectId, onCreateModeChange }: {
  projectId: string;
  onCreateModeChange?: (creating: boolean) => void;
}) {
  const { t } = useI18n();
  const [collection, setCollection] = useState<Awaited<ReturnType<typeof api.list>>>();
  const [draft, setDraft] = useState<CustomEvaluator>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [page, setPage] = useState(1);
  const [revision, refresh] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const request = useWrite();
  useEffect(() => {
    const controller = new AbortController();
    api.list(projectId, controller.signal).then(data => {
      if (!controller.signal.aborted) { setCollection(data); setError(''); }
    }).catch(failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [projectId, revision]);
  const search = query.trim().toLowerCase();
  const filtered = collection?.evaluators.filter(item => {
    const text = [item.name, item.description, item.llmConfig?.model].join(' ');
    return text.toLowerCase().includes(search);
  }) ?? [];
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / EVALUATORS_PER_PAGE)));
  const offset = (current - 1) * EVALUATORS_PER_PAGE;
  function goToPage(next: number) {
    setPage(next);
    list.current?.scrollTo({ top: 0 });
  }
  function create() {
    setDraft({ id: 'custom-' + requestUuid(), name: '', description: '', category: 'res', status: 'draft',
      evaluatorType: 'LLM', llmConfig: { systemPrompt: '' } });
    onCreateModeChange?.(true);
  }
  function closeCreate() {
    setDraft(undefined);
    onCreateModeChange?.(false);
  }
  function deleteEvaluator(item: CustomEvaluator) {
    if (!collection || !window.confirm(t(copy + 'deleteEvaluator', { name: item.name }))) return;
    void request.run(async signal => {
      const next = await api.replace(projectId, collection.evaluators.filter(other => other.id !== item.id), collection.revision, signal);
      if (!signal.aborted) setCollection(next);
    });
  }
  const createButton = (plus = false) => <button className={'ai-btn-p inline-flex items-center gap-1 ' + actionClass} type="button"
    onClick={create} disabled={!collection}>{plus && <Plus className="size-3.5" aria-hidden="true" />}{t(copy + 'newCustomEvaluator')}</button>;
  const refreshLabel = t('evaluation.experimentWorkspace.refresh');
  const layoutLabel = t('evaluation.evaluatorLibrary.' + (layout === 'grid' ? 'listView' : 'gridView'));

  if (draft && collection) return <section className="min-h-0 flex-1 overflow-y-auto">
    <div className="max-w-[800px] py-5">
      <div className="mb-6 flex items-center gap-3">
        <button type="button" className={'ai-btn-s min-w-9 px-2.5 py-1.5 ' + actionClass} onClick={closeCreate} aria-label={t('common.back')}>
          <ArrowLeft className="size-3.5" aria-hidden="true" />
        </button>
        <h2 className="text-lg font-semibold">{t(copy + 'newCustomEvaluator')}</h2>
      </div>
      <EvaluatorEditor key={draft.id} projectId={projectId} initial={draft} editing={false} onCancel={closeCreate} onSave={async (item, _, signal) => {
        const result = await api.replace(projectId, [item, ...collection.evaluators], collection.revision, signal);
        if (!signal.aborted) { setCollection(result); closeCreate(); goToPage(1); setQuery(''); }
      }} />
    </div>
  </section>;

  return <section className="flex min-h-0 flex-1 flex-col overflow-hidden pt-4">
    <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-2.5">
      <Input type="search" aria-label={t('evaluation.evaluatorLibrary.searchName')} placeholder={t('evaluation.evaluatorLibrary.searchName')}
        value={query} onChange={event => { setQuery(event.target.value); goToPage(1); }}
        className="h-[34px] min-w-40 max-w-[280px] flex-[1_1_160px] rounded-lg border-[var(--input-border)] bg-[var(--input-bg)] text-[13px]" />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={'ai-btn-s ' + actionClass} title={refreshLabel} aria-label={refreshLabel}
          onClick={() => { refresh(value => value + 1); goToPage(1); }}><RefreshCw className="size-3.5" aria-hidden="true" /></button>
        <button type="button" className={'ai-btn-s ' + actionClass} title={layoutLabel} aria-label={layoutLabel}
          onClick={() => setLayout(value => value === 'grid' ? 'list' : 'grid')}>
          {layout === 'grid' ? <List className="size-3.5" aria-hidden="true" /> : <Grid2X2 className="size-3.5" aria-hidden="true" />}
        </button>
        {createButton(true)}
      </div>
    </div>
    {(error || request.error) && <p role="alert" className="break-words text-sm text-error">{error || request.error}</p>}
    {!collection && !error && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.customEvaluatorWorkspace.loadingCustomEvaluators')}</p>}
    <div ref={list} className="@container min-h-0 flex-1 overflow-y-auto">
      {collection && !filtered.length && <div className="space-y-3 rounded-lg border border-dashed border-border bg-background-secondary px-7 py-12 text-center">
        <h3 className="text-[15px] font-medium">{t(query.trim() ? 'evaluation.evaluatorLibrary.noMatches' : copy + 'noCustomEvaluatorsYet')}</h3>
        {!query.trim() && <>
          <p className="text-[13px] text-foreground-muted">{t(copy + 'emptyDescription')}</p>
          {createButton()}
        </>}
      </div>}
      {filtered.length > 0 && <ul className={layout === 'grid' ? 'grid grid-cols-1 gap-3 @min-[652px]:grid-cols-2' : 'flex flex-col gap-2'}>
        {filtered.slice(offset, offset + EVALUATORS_PER_PAGE).map(item =>
          <CustomEvaluatorCard key={item.id} item={item} layout={layout} deleting={request.busy} onDelete={() => deleteEvaluator(item)} />)}
      </ul>}
    </div>
    <EvaluatorPagination total={filtered.length} page={current} setPage={goToPage} className="mt-0 py-3" />
  </section>;
}

export function CustomEvaluatorDetail({ projectId, id, version }: { projectId: string; id: string; version?: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [view, setView] = useState<EvaluatorVersionView>();
  const [error, setError] = useState<unknown>();
  const returnTo = base + encodeURIComponent(id) + '?' + new URLSearchParams(version ? { custom: '1', version } : { custom: '1' });
  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setView(undefined);
    api.readVersion(projectId, id, version, controller.signal).then(result => {
      if (!controller.signal.aborted) setView(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure);
    });
    return () => controller.abort();
  }, [projectId, id, version]);

  return <>
    <Link href="/metrics" className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.customEvaluatorWorkspace.backToEvaluators')}</Link>
    <PageHeader title={view?.selected.evaluator.name ?? t('evaluation.customEvaluatorWorkspace.customEvaluators')} description={id} />
    {error !== undefined && <div role="alert" className="mb-3 space-y-2 text-sm">
      <p className="break-words text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href={'/login?' + new URLSearchParams({ returnTo })} className="text-primary hover:underline">
          {t('evaluation.evaluatorDetail.connectToProject')}
        </Link>}
    </div>}
    {!view && error === undefined && <p role="status" className="text-sm">{t('evaluation.customEvaluatorWorkspace.loadingVersions')}</p>}
    {view && <>
      <nav aria-label={t('evaluation.customEvaluatorWorkspace.evaluatorVersion')} className="mb-4 flex flex-wrap gap-2 text-sm">
        {view.versions.map(item => <Link key={item.id} aria-current={item.id === view.selected.id ? 'page' : undefined}
          className="text-primary hover:underline" title={item.note}
          href={base + encodeURIComponent(id) + '?' + new URLSearchParams({ custom: '1', version: item.id })}>
          v{item.version}{item.version === view.publishedVersion ? t('evaluation.customEvaluatorWorkspace.publishedVersion') : ''}
        </Link>)}
      </nav>
      <EvaluatorEditor key={view.selected.id} projectId={projectId} editing readOnly={view.readOnly}
        initial={view.selected.evaluator} version={view.selected.id} onSave={async (item, note, signal) => {
          const saved = await api.publish(projectId, id, item, view, note, signal);
          if (!signal.aborted) {
            setView(saved);
            router.replace(base + encodeURIComponent(id) + '?custom=1');
          }
        }} />
    </>}
  </>;
}

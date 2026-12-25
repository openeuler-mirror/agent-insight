'use client';

import { ArrowLeft, FileText, FolderSearch, Grid2X2, List, Plus, RefreshCw, Search, Upload } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/shared/ui/dialog';
import { Input } from '@/components/shared/ui/input';
import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import {
  createCustomEvaluatorApi, evaluatorVariables,
  type CustomEvaluator, type EvaluatorSkill, type EvaluatorVersionView,
} from '@/lib/api/modules/evaluation/custom-evaluators';
import type { OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { compareCustomEvaluatorVersions } from '@/lib/modules/evaluation/custom-evaluator-version-comparison';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { useI18n } from '@/i18n/provider';
import { EVALUATORS_PER_PAGE, EvaluatorPagination } from './EvaluatorPagination';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import promptStyles from './EvaluatorPrompt.module.css';

const api = createCustomEvaluatorApi();
const optimization = createSkillLibraryClient();
const field = 'w-full rounded-md border border-border bg-background p-2 text-sm';
const pointField = promptStyles.pointField + ' h-8 min-w-0';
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
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [library, setLibrary] = useState<OptimizationSkill[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [replacing, setReplacing] = useState<EvaluatorSkill>();
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [preview, setPreview] = useState<{
    skill: EvaluatorSkill;
    paths: string[];
    path?: string;
    text?: string;
    truncated?: boolean;
    pending?: boolean;
    fromLibrary?: boolean;
  }>();
  const [error, setError] = useState('');

  function sourceLabel(skill: EvaluatorSkill) {
    const libraryVersion = skill.kind === 'library' ? skill.version : skill.kind === 'snapshot' && skill.source?.kind === 'library'
      ? skill.source.version : undefined;
    if (libraryVersion !== undefined) return t(copy + 'librarySkillSource', { version: libraryVersion });
    return t(copy + 'localSkillSource');
  }

  async function getPreview(skill: EvaluatorSkill, signal: AbortSignal, path: string, paths?: string[]) {
    if (skill.kind === 'library') {
      if (skill.sourceOwner === undefined && !paths && path === 'SKILL.md') {
        const detail = await optimization.getVersion(projectId, skill.name, skill.version, signal);
        return { path, paths: ['SKILL.md', ...detail.files.filter(name => name !== 'SKILL.md')], text: detail.content };
      }
      const detail = !paths && skill.sourceOwner !== undefined
        ? await optimization.getSkill(projectId, skill.name, signal, { sourceOwner: skill.sourceOwner, previewVersion: skill.version })
        : undefined;
      const file = await optimization.getFile(projectId, skill.name, skill.version, path, signal, skill.sourceOwner);
      return { path, paths: paths ?? ['SKILL.md', ...(detail?.files ?? []).map(item => item.path).filter(name => name !== 'SKILL.md')],
        text: file.isText ? file.content : t(copy + 'binaryFile'), truncated: file.isText && file.truncated };
    }
    if (skill.kind === 'snapshot' && !evaluatorId) throw new Error(t(copy + 'missingEvaluatorId') + ' · WEB_EVALUATOR_SKILL_SCOPE');
    const result = skill.kind === 'local'
      ? await api.importFiles(projectId, skill.importToken, path, signal)
      : await api.savedFiles(projectId, evaluatorId!, skill.name, version, path, signal);
    return { path, paths: result.files.map(file => file.path), truncated: result.file?.truncated,
      text: result.file ? result.file.isText ? result.file.content ?? '' : t(copy + 'binaryFile') : undefined };
  }

  function showPreview(skill: EvaluatorSkill, pending = false, fromLibrary = false) {
    setError('');
    void request.run(async signal => {
      const file = await getPreview(skill, signal, 'SKILL.md');
      if (!signal.aborted) {
        setLibraryOpen(false);
        setPreview({ skill, ...file, pending, fromLibrary });
      }
    });
  }

  function loadLibrary(query: string, next?: string) {
    void request.run(async signal => {
      const response = await optimization.listSkills(projectId, signal, next, { search: query });
      if (signal.aborted) return;
      setLibrary(previous => next ? [...previous, ...response.items] : response.items);
      setCursor(response.nextCursor);
    });
  }

  function openLibrary(skill?: EvaluatorSkill) {
    menu.current?.hidePopover();
    setError('');
    setReplacing(skill);
    setVersions({});
    setLibrary([]);
    setCursor(undefined);
    const query = skill?.name ?? '';
    setSearchText(query);
    setSearch(query);
    setLibraryOpen(true);
    loadLibrary(query);
  }

  function updateSkills() {
    if (!preview || disabled) return;
    const skill = preview.skill;
    const others = skills.filter(item => item.name !== (preview.fromLibrary ? replacing?.name : undefined));
    if (others.length >= 8 || others.some(item => item.name === skill.name)) {
      setError(t(copy + 'linkUpToSkillsWithDistinct') + ' · WEB_EVALUATOR_SKILL_LIMIT');
      return;
    }
    onChange(preview.fromLibrary && replacing
      ? skills.map(item => item.name === replacing.name ? skill : item)
      : [...skills, skill]);
    setPreview(undefined);
    setReplacing(undefined);
  }

  function importFolder(files: File[]) {
    if (!files.length) return;
    const root = files[0].webkitRelativePath.split('/')[0];
    const valid = root && files.length <= 256 && files.reduce((sum, file) => sum + file.size, 0) <= 10 * 1024 ** 2 &&
      files.every(file => file.webkitRelativePath.startsWith(root + '/')) &&
      files.some(file => file.webkitRelativePath === root + '/SKILL.md');
    if (!valid) {
      setError(t(copy + 'selectASingleFolderContainingSkill') + ' · WEB_EVALUATOR_SKILL_INPUT');
      return;
    }
    setError('');
    setReplacing(undefined);
    void request.run(async signal => {
      const result = await api.importSkill(projectId, files, signal);
      if (signal.aborted) return;
      const skill = { kind: 'local' as const, name: result.name, importToken: result.importToken };
      const file = await getPreview(skill, signal, 'SKILL.md');
      if (!signal.aborted) setPreview({ ...file, skill, pending: true });
    });
  }

  const replacingOwner = replacing?.kind === 'library' ? replacing.sourceOwner
    : replacing?.kind === 'snapshot' && replacing.source?.kind === 'library' ? replacing.source.sourceOwner : undefined;
  const entries = replacing ? library.filter(item => item.name === replacing.name && (item.sourceOwner ?? null) === (replacingOwner ?? null)) : library;
  const issue = error || request.error;
  const addLabel = t(copy + 'addSkill');
  const viewLabel = t(copy + 'viewSkillFiles');
  const libraryTitle = replacing ? t(copy + 'changeSkillVersion') + ' · ' + replacing.name : t(copy + 'selectFromTheSkillLibrary');
  const previewTitle = preview?.pending ? t(copy + (preview.fromLibrary && replacing ? 'confirmReplaceSkill' : 'confirmAddSkill')) : viewLabel;

  return <section className="my-5 space-y-3 rounded-lg border border-border bg-background p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-sm font-semibold">{t(copy + 'optionalSkills')}</h3>
      {!disabled && <button type="button" className={'ai-btn-s inline-flex items-center gap-1 ' + actionClass}
        popoverTarget={menuId} aria-haspopup="menu" disabled={request.busy || skills.length >= 8}
        onClick={event => {
          const panel = menu.current;
          if (!panel || panel.matches(':popover-open')) return;
          const anchor = event.currentTarget.getBoundingClientRect();
          panel.style.right = Math.max(8, window.innerWidth - anchor.right) + 'px';
          const opensBelow = anchor.bottom + 92 <= window.innerHeight || anchor.top < 92;
          panel.style.top = opensBelow ? anchor.bottom + 6 + 'px' : 'auto';
          panel.style.bottom = opensBelow ? 'auto' : window.innerHeight - anchor.top + 6 + 'px';
        }}>
        <Plus className="size-3.5" aria-hidden="true" />{addLabel}
      </button>}
    </div>
    <p className="text-xs text-foreground-muted">{t(copy + 'skillsParticipation')}</p>
    {!skills.length && !disabled && <p className="text-xs text-foreground-secondary">{t(copy + 'emptySkillOptions')}</p>}
    {!!skills.length && <ul className="space-y-2">
      {skills.map(skill => <li key={skill.name} className="flex flex-wrap items-center gap-3 rounded border border-border p-3 text-xs">
        <span className="mr-auto min-w-0 break-words"><strong>{skill.name}</strong>
          <span className="ml-2 text-foreground-muted">{sourceLabel(skill)}</span>
        </span>
        <button type="button" className={'ai-btn-s ' + actionClass} disabled={request.busy}
          onClick={() => showPreview(skill)}>{viewLabel}</button>
        {!disabled && (skill.kind === 'library' || (skill.kind === 'snapshot' && skill.source?.kind === 'library')) &&
          <button type="button" className={'ai-btn-s ' + actionClass} disabled={request.busy}
            onClick={() => openLibrary(skill)}>{t(copy + 'changeSkillVersion')}</button>}
        {!disabled && <button type="button" className={'ai-btn-s ' + actionClass} disabled={request.busy}
          onClick={() => { onChange(skills.filter(item => item.name !== skill.name)); setError(''); }}>{t(copy + 'remove')}</button>}
      </li>)}
    </ul>}
    {!disabled && <>
      <div id={menuId} ref={menu} popover="auto" role="menu" aria-label={addLabel}
        className="ai-dataset-menu fixed inset-auto m-0 w-max max-w-[90vw]"
        onToggle={event => {
          if (event.newState === 'open') event.currentTarget.querySelector('button')?.focus({ preventScroll: true });
        }}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
          buttons.find(button => button !== document.activeElement)?.focus();
        }}>
        <button type="button" role="menuitem" className="ai-dataset-menu-item" onClick={() => openLibrary()}>
          <FolderSearch className="size-4" aria-hidden="true" />{t(copy + 'selectFromTheSkillLibrary')}
        </button>
        <button type="button" role="menuitem" className="ai-dataset-menu-item" onClick={() => {
          menu.current?.hidePopover();
          folderInput.current?.click();
        }}>
          <Upload className="size-4" aria-hidden="true" />{t(copy + 'importSkillFolderMenu')}
        </button>
      </div>
      <input ref={folderInput} type="file" multiple {...{ webkitdirectory: '' }} hidden
        aria-label={t(copy + 'importSkillFolder')} onChange={event => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          importFolder(files);
        }} />
    </>}
    {issue && !libraryOpen && !preview && <p role="alert" className="text-sm text-error">{issue}</p>}
    {request.busy && !libraryOpen && !preview && <p role="status" className="text-xs text-foreground-muted">{t('common.loading')}</p>}

    <Dialog open={libraryOpen} onOpenChange={open => { if (!request.busy) setLibraryOpen(open); }}>
      <DialogContent className="max-w-5xl overflow-hidden p-0 open:gap-0">
        <DialogHeader className="border-b border-border px-5 py-4 pr-12">
          <div className="flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary-subtle text-primary">
              <FolderSearch className="size-4" aria-hidden="true" />
            </span>
            <div>
              <DialogTitle className="text-sm">{libraryTitle}</DialogTitle>
              <DialogDescription className="text-xs text-foreground-muted">{t(copy + 'skillVersionPinned')}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        {!replacing && <div className="flex gap-2 border-b border-border bg-background-secondary px-5 py-3">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-foreground-muted" aria-hidden="true" />
            <Input className="pl-9" type="search" value={searchText} aria-label={t(copy + 'searchSkills')}
              placeholder={t(copy + 'searchSkills')} onChange={event => setSearchText(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                if (request.busy) return;
                setSearch(searchText.trim());
                loadLibrary(searchText.trim());
              }} />
          </div>
          <Button type="button" size="sm" disabled={request.busy} onClick={() => { setSearch(searchText.trim()); loadLibrary(searchText.trim()); }}>
            {t(copy + 'searchSkillLibrary')}
          </Button>
        </div>}
        <div className="max-h-[58vh] min-h-40 overflow-y-auto p-5">
          {issue && <p role="alert" className="mb-3 text-sm text-error">{issue}</p>}
          {request.busy && <p role="status" className="mb-3 text-xs text-foreground-muted">{t('common.loading')}</p>}
          {!entries.length && !request.busy && !issue && <p className="text-sm text-foreground-muted">{t(copy + 'noAvailableSkills')}</p>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {entries.map(item => {
              const key = JSON.stringify([item.sourceOwner ?? null, item.name]);
              const selectedVersion = versions[key] ?? item.versions[0]?.version;
              const skill = selectedVersion === undefined ? undefined : {
                kind: 'library' as const, name: item.name, sourceOwner: item.sourceOwner, version: selectedVersion,
              };
              const duplicate = skills.some(existing => existing.name === item.name && existing.name !== replacing?.name);
              return <article key={key} className="flex min-h-36 flex-col gap-2 rounded-lg border border-border p-3.5">
                <div><h3 className="break-words text-sm font-semibold">{item.name}</h3>
                  {(item.category || item.sourceOwner) && <p className="text-xs text-foreground-muted">
                    {[item.category, item.sourceOwner].filter(Boolean).join(' · ')}
                  </p>}
                </div>
                {item.description && <p className="line-clamp-2 text-xs text-foreground-secondary">{item.description}</p>}
                <div className="mt-auto flex flex-wrap items-center gap-1.5">
                  <ChoiceSelect className="h-8 min-w-16 flex-1 text-xs"
                    label={item.name + ' · ' + t('common.version')} value={selectedVersion ?? ''} disabled={!skill || request.busy}
                    onValueChange={nextValue => setVersions(previous => ({ ...previous, [key]: Number(nextValue) }))}>
                    {item.versions.map(itemVersion => <option key={itemVersion.version} value={itemVersion.version}>v{itemVersion.version}</option>)}
                  </ChoiceSelect>
                  <button type="button" className={'ai-btn-s ' + actionClass} disabled={!skill || request.busy}
                    onClick={() => skill && showPreview(skill, false, true)}>{viewLabel}</button>
                  <button type="button" className={'ai-btn-p ' + actionClass} disabled={!skill || duplicate || request.busy}
                    onClick={() => skill && showPreview(skill, true, true)}>{t(copy + (duplicate ? 'skillAlreadyAdded' : 'chooseSkill'))}</button>
                </div>
              </article>;
            })}
          </div>
          {cursor && <button type="button" className={'ai-btn-s mt-3 ' + actionClass} disabled={request.busy} onClick={() => loadLibrary(search, cursor)}>
            {t(copy + 'loadMore')}
          </button>}
        </div>
      </DialogContent>
    </Dialog>

    <Dialog open={Boolean(preview)} onOpenChange={open => { if (!open && !request.busy) { setPreview(undefined); setError(''); } }}>
      {preview && <DialogContent className="max-w-5xl overflow-hidden p-0 open:gap-0">
        <DialogHeader className="border-b border-border px-5 py-4 pr-12">
          <DialogTitle>{previewTitle} · {preview.skill.name}</DialogTitle>
          <DialogDescription className="text-xs">{sourceLabel(preview.skill)} · {t(copy + 'skillReadOnlyPreview', { count: preview.paths.length })}</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-64 grid-cols-[minmax(6rem,26%)_1fr]">
          <aside className="max-h-[54vh] overflow-auto border-r border-border bg-background-secondary p-3" aria-label={t(copy + 'skillFiles')}>
            {preview.paths.map(path => <button type="button" key={path} aria-pressed={path === preview.path} disabled={request.busy}
              className="mb-1 flex w-full items-start gap-1.5 break-all rounded px-2 py-1.5 text-left text-xs hover:bg-background aria-pressed:bg-primary-subtle aria-pressed:text-primary"
              onClick={() => {
                setError('');
                void request.run(async signal => {
                  const next = await getPreview(preview.skill, signal, path, preview.paths);
                  if (!signal.aborted) setPreview({ ...preview, ...next });
                });
              }}><FileText className="size-3.5 shrink-0" aria-hidden="true" />{path}</button>)}
          </aside>
          <div className="min-w-0 max-h-[54vh] overflow-auto p-4 text-xs">
            <p className="mb-3 break-all font-semibold">{preview.path}</p>
            {request.busy && <p role="status" className="mb-2 text-foreground-muted">{t('common.loading')}</p>}
            {preview.truncated && <p className="mb-2 text-foreground-muted">{t(copy + 'skillPreviewTruncated')}</p>}
            <pre className="whitespace-pre-wrap break-words leading-6">{preview.text}</pre>
          </div>
        </div>
        {issue && <p role="alert" className="px-5 py-2 text-sm text-error">{issue}</p>}
        <DialogFooter className="border-t border-border px-5 py-3">
          {preview.fromLibrary && <button type="button" className={'ai-btn-s mr-auto ' + actionClass} disabled={request.busy}
            onClick={() => { setPreview(undefined); setError(''); setLibraryOpen(true); }}>{t(copy + 'backToSkillLibrary')}</button>}
          <button type="button" className={'ai-btn-s ' + actionClass} disabled={request.busy}
            onClick={() => { setPreview(undefined); setError(''); }}>{t('common.close')}</button>
          {preview.pending && <button type="button" className={'ai-btn-p ' + actionClass} disabled={request.busy || disabled}
            onClick={updateSkills}>{t(copy + (preview.fromLibrary && replacing ? 'replaceEvaluatorsSkill' : 'addSkillToEvaluator'))}</button>}
        </DialogFooter>
      </DialogContent>}
    </Dialog>
  </section>;
}

function EvaluatorEditor({ projectId, initial, editing, version, firstPublication = false, readOnly = false, onCancel, onSave }: {
  projectId: string;
  initial: CustomEvaluator;
  editing: boolean;
  version?: string;
  readOnly?: boolean;
  firstPublication?: boolean;
  onCancel?: () => void;
  onSave: (evaluator: CustomEvaluator, note: string, signal: AbortSignal) => Promise<void>;
}) {
  const { t } = useI18n();
  const request = useWrite();
  const [draft, setDraft] = useState(initial);
  const [note, setNote] = useState('');
  const [inputError, setInputError] = useState('');
  const nameHint = useId();
  const traceNameHint = nameHint + '-trace';
  const systemPrompt = useRef<HTMLTextAreaElement>(null);
  const llm = draft.llmConfig;
  const code = draft.codeConfig;
  const points = draft.pointsDef ?? [];
  const variables = promptVariables([llm?.systemPrompt, llm?.userPrompt].join('\n'));
  const usedVariables = evaluatorVariables.filter(name => variables.has(name));
  const promptExample = [t(copy + 'promptPlaceholder'),
    ...evaluatorVariables.map(name => '{{' + name + '}} · ' + t(copy + 'variable_' + name)),
    '', t(copy + 'promptOutputHelp')].join('\n');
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
    const forbidden = [...[prompt, llm?.userPrompt].join('\n').matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].find(match =>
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
        <h2 className="ai-section-title">{t(copy + 'configuration')}</h2>
        <div className="grid gap-1.5">
          <label htmlFor={nameHint + '-name'} className="text-xs font-semibold">
            <span className="text-error" aria-hidden="true">* </span>{t(copy + 'name')}
          </label>
          <Input id={nameHint + '-name'} aria-describedby={nameHint + ' ' + traceNameHint} value={draft.name}
            maxLength={nameLength} required onChange={event => setDraft({ ...draft, name: event.target.value })} />
          <p className="text-[11px] text-foreground-muted">
            <span id={traceNameHint}>{t(copy + 'traceNameHelp')}</span>{' '}
            <span id={nameHint}>{t(copy + 'useLettersDigitsUnderscoresOrHyphens')}</span>
          </p>
        </div>
        <label className="grid gap-1.5 text-xs font-semibold">{t(copy + 'descriptionField')}
          <textarea className={field + ' font-normal'} rows={2} value={draft.description} maxLength={200}
            onChange={event => setDraft({ ...draft, description: event.target.value })} />
        </label>
      </div> : <section className="space-y-3.5">
        <h3 className="ai-section-title">{t(copy + 'basicInformation')}</h3>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameHint + '-name'} className="text-xs font-semibold">
            <span className="text-error" aria-hidden="true">*</span> {t(copy + 'name')}
          </label>
          <Input id={nameHint + '-name'} className="rounded-lg border-[var(--input-border)] bg-[var(--input-bg)] text-[13px]" required
            aria-describedby={nameHint} placeholder="custom_eval_agent" value={draft.name} maxLength={nameLength}
            onChange={event => setDraft({ ...draft, name: event.target.value })} />
          <span id={nameHint} className="text-[11px] text-foreground-muted">
            {t(copy + 'traceNameHelp')}{' '}{t(copy + 'useLettersDigitsUnderscoresOrHyphens')}
          </span>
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
            <span className="text-error" aria-hidden="true">* </span>
            {t(copy + (editing ? 'systemPrompt' : 'evaluationPrompt'))}
          </label>
          {!readOnly && <div role="group" className="flex flex-wrap gap-1.5" aria-label={t(copy + 'availablePromptVariables')}>
            {evaluatorVariables.map(name => <button type="button" key={name}
              title={t(copy + 'insertPromptVariable', { variable: '{{' + name + '}}' })}
              className={'ai-btn-s ' + promptStyles.variableButton + ' ' + actionClass} onClick={() => insertVariable(name)}>
              {'{{' + name + '}}'} {' ' + t(copy + 'variable_' + name)}
            </button>)}
          </div>}
          <textarea id={nameHint + '-prompt'} ref={systemPrompt}
            className={promptStyles.systemPrompt + (editing ? '' : ' ' + promptStyles.systemPromptCreate)}
            rows={editing ? 10 : 12} required spellCheck={false} value={llm.systemPrompt} placeholder={promptExample}
            onChange={event => setDraft({ ...draft, llmConfig: { ...llm, systemPrompt: event.target.value } })} />
          {!editing && <div className="flex min-h-[18px] flex-wrap items-center gap-2 text-[11px] text-foreground-muted">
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
        <section aria-label={t(copy + 'optionalScoringCriteria')} className="flex flex-col gap-2">
          <h4 className="text-xs font-semibold">{t(copy + 'optionalScoringCriteria')}</h4>
          {points.map((point, index) => <div className="flex flex-wrap items-center gap-2" key={index}>
            <input className={pointField + ' w-full sm:w-[200px] sm:shrink-0'} placeholder={t(copy + 'criterionNamePlaceholder')}
              aria-label={t(copy + 'criterion', { value1: index + 1 })} value={point.label} onChange={event =>
              setDraft({ ...draft, pointsDef: points.map((item, row) => row === index ? { ...item, label: event.target.value } : item) })} />
            <input className={pointField + ' flex-1'} placeholder={t(copy + 'criterionDescriptionPlaceholder')}
              aria-label={t(copy + 'criterionDescription', { value1: index + 1 })} value={point.note ?? ''} onChange={event =>
              setDraft({ ...draft, pointsDef: points.map((item, row) => row === index ? { ...item, note: event.target.value } : item) })} />
            <button type="button" className={'ai-btn-s shrink-0 ' + actionClass} aria-label={t(copy + 'removeCriterion')}
              title={t(copy + 'removeCriterion')} style={{ color: 'var(--error)' }}
              onClick={() => setDraft({ ...draft, pointsDef: points.filter((_, row) => row !== index) })}>×</button>
          </div>)}
          <button type="button" className={'ai-btn-s self-start ' + actionClass} onClick={() => setDraft({ ...draft, pointsDef: [...points, { label: '' }] })}>
            ＋ {t(copy + 'addCriterion')}
          </button>
        </section>
      </section>}
      {code && <>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.programmingLanguage')}
          <ChoiceSelect label={t('evaluation.customEvaluatorWorkspace.programmingLanguage')} className="mt-1 w-full" value={code.language}
            onValueChange={nextValue =>
              setDraft({ ...draft, codeConfig: { ...code, language: nextValue === 'python' ? 'python' : 'javascript' } })}>
            <option value="python">Python</option><option value="javascript">JavaScript</option>
          </ChoiceSelect>
        </label>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.scoringMethod')}
          <ChoiceSelect label={t('evaluation.customEvaluatorWorkspace.scoringMethod')} className="mt-1 w-full" value={code.scoreMode === 'pass-fail' ? 'pass-fail' : '0-100'}
            onValueChange={nextValue =>
              setDraft({ ...draft, codeConfig: { ...code, scoreMode: nextValue === 'pass-fail' ? 'pass-fail' : '0-100' } })}>
            <option value="0-100">0–100</option><option value="pass-fail">{t('evaluation.customEvaluatorWorkspace.passFail')}</option>
          </ChoiceSelect>
        </label>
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
          {t(copy + (editing ? firstPublication ? 'publishFirstVersion' : 'saveAndPublishNewVersion' : 'createAndPublish'))}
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
  const variables = promptVariables([llm?.systemPrompt, llm?.userPrompt].join('\n'));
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

export function ExperimentEvaluatorCreator({ projectId, onClose, onSaved }: {
  projectId: string; onClose(): void; onSaved(name: string): void;
}) {
  const { t } = useI18n();
  const [draft] = useState<CustomEvaluator>(() => ({ id: 'custom-' + requestUuid(), name: '', description: '', category: 'res',
    status: 'ready', evaluatorType: 'LLM', llmConfig: { systemPrompt: '' } }));
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] max-w-4xl overflow-auto" onSubmit={event => event.stopPropagation()}>
      <DialogTitle>{t(copy + 'newCustomEvaluator')}</DialogTitle>
      <DialogDescription>{t('evaluation.flow.createEvaluatorHelp')}</DialogDescription>
      <EvaluatorEditor projectId={projectId} initial={draft} editing={false} onCancel={onClose} onSave={async (item, _, signal) => {
        const collection = await api.list(projectId, signal);
        await api.replace(projectId, [item, ...collection.evaluators], collection.revision, signal);
        if (!signal.aborted) onSaved(item.name);
      }} />
    </DialogContent>
  </Dialog>;
}

export function CustomEvaluatorCatalog({ projectId, onCreateModeChange }: {
  projectId: string;
  onCreateModeChange?: (creating: boolean) => void;
}) {
  const { t } = useI18n();
  const [collection, setCollection] = useState<Awaited<ReturnType<typeof api.list>>>();
  const [draft, setDraft] = useState<CustomEvaluator>();
  const [createdName, setCreatedName] = useState('');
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
    setCreatedName('');
    setDraft({ id: 'custom-' + requestUuid(), name: '', description: '', category: 'res', status: 'ready',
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

  if (draft && collection) return <section>
    <div className="max-w-[800px] py-5">
      <div className="mb-6 flex items-center gap-3">
        <button type="button" className={'ai-btn-s min-w-9 px-2.5 py-1.5 ' + actionClass} onClick={closeCreate} aria-label={t('common.back')}>
          <ArrowLeft className="size-3.5" aria-hidden="true" />
        </button>
        <h2 className="text-lg font-semibold">{t(copy + 'newCustomEvaluator')}</h2>
      </div>
      <EvaluatorEditor key={draft.id} projectId={projectId} initial={draft} editing={false} onCancel={closeCreate} onSave={async (item, _, signal) => {
        const result = await api.replace(projectId, [item, ...collection.evaluators], collection.revision, signal);
        if (!signal.aborted) {
          setCollection(result);
          setQuery('');
          goToPage(1);
          setCreatedName(item.name);
          closeCreate();
        }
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
    {createdName && <p role="status" className="mb-3 shrink-0 break-words text-sm text-foreground-secondary">
      {t(copy + 'firstVersionPublished', { name: createdName })}
    </p>}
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

function EvaluatorVersionComparison({ projectId, id, view }: { projectId: string; id: string; view: EvaluatorVersionView }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState('');
  const candidates = view.versions.filter(item => item.id !== view.selected.id);
  const fallback = candidates.find(item => item.version < view.selected.version) ?? candidates[0];
  const compareId = candidates.find(item => item.id === version)?.id ?? fallback?.id;
  const load = useCallback((signal: AbortSignal) => api.readVersion(projectId, id, compareId, signal), [projectId, id, compareId]);
  const state = useInsightRead(load, open && Boolean(compareId));
  const differences = state?.data ? compareCustomEvaluatorVersions(state.data.selected.evaluator, view.selected.evaluator) : [];

  type ComparedValue = typeof differences[number]['before'];
  function valueText(value: ComparedValue, key: typeof differences[number]['key']) {
    if (value === undefined) return '—';
    if (key === 'category') return t(copy + (value === 'res' ? 'resultEvaluation' : 'trajectoryEvaluation'));
    if (key === 'versionStatus') return t(copy + (value === 'ready' ? 'published' : 'draft'));
    if (typeof value === 'string') return value;
    if (key === 'scoringCriteria' && Array.isArray(value)) return value.map(item => 'note' in item && item.note
      ? item.label + '\n' + item.note : 'label' in item ? item.label : '').join('\n\n');
    return JSON.stringify(value, null, 2);
  }

  if (!fallback) return null;
  return <>
    <label className="flex w-fit items-center gap-2">
      <input type="checkbox" checked={open} className="accent-primary" onChange={event => setOpen(event.target.checked)} />
      {t(copy + 'compareVersions')}
    </label>
    {open && <section className="grid min-w-0 basis-full gap-3 rounded-md border border-border p-3" aria-label={t(copy + 'compareVersions')}>
      <div className="w-fit">
        <ChoiceSelect className="h-8 min-w-28 text-xs" label={t(copy + 'compareWithVersion')} value={compareId ?? ''} onValueChange={setVersion}
          options={candidates.map(item => ({ value: item.id,
            label: 'v' + item.version + (item.version === view.publishedVersion ? t(copy + 'publishedVersion') : '') }))} />
      </div>
      <InsightReadState state={state} loading={t(copy + 'loadingVersionDifference')} />
      {state?.data && (differences.length ? <div className="overflow-x-auto">
        <table aria-label={t(copy + 'versionDifference')} className="w-full min-w-[26rem] table-fixed border-collapse text-left">
          <thead className="bg-background-secondary">
            <tr>
              <th scope="col" className="w-24 border border-border p-2">{t(copy + 'configurationField')}</th>
              <th scope="col" className="border border-border p-2">{t(copy + 'comparisonVersionHeading', { version: state.data.selected.version })}</th>
              <th scope="col" className="border border-border p-2">{t(copy + 'currentVersionHeading', { version: view.selected.version })}</th>
            </tr>
          </thead>
          <tbody>
            {differences.map(change => <tr key={change.key}>
              <th scope="row" className="border border-border p-2 align-top font-medium">{t(copy + change.key)}</th>
              {[change.before, change.after].map((value, index) => <td key={index} className="border border-border p-2 align-top">
                <div className="max-h-52 overflow-auto whitespace-pre-wrap break-words">{valueText(value, change.key)}</div>
              </td>)}
            </tr>)}
          </tbody>
        </table>
      </div> : <p className="text-foreground-muted">{t(copy + 'versionsIdentical')}</p>)}
    </section>}
  </>;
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

  const versionNote = view?.versions.find(item => item.id === view.selected.id)?.note;
  return <div className={'mx-auto w-full ' + (view?.selected.evaluator.evaluatorType === 'Code' ? 'max-w-[74rem]' : 'max-w-[43rem]')}>
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Link href="/metrics" className={'ai-btn-s inline-flex items-center gap-1.5 ' + actionClass}>
        <ArrowLeft size={14} aria-hidden="true" />{t(copy + 'backToEvaluators')}
      </Link>
      <span aria-hidden="true" className="text-foreground-muted">/</span>
      <h1 className="break-words text-lg font-semibold">{view?.selected.evaluator.name ?? t(copy + 'customEvaluators')}</h1>
      {view && <span className={tagClass}>
        {view.selected.evaluator.evaluatorType} · {t(copy + (view.selected.evaluator.category === 'traj' ? 'trajectoryEvaluation' : 'resultEvaluation'))}
      </span>}
    </div>
    {error !== undefined && <div role="alert" className="mb-3 space-y-2 text-sm">
      <p className="break-words text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href={'/login?' + new URLSearchParams({ returnTo })} className="text-primary hover:underline">
          {t('evaluation.evaluatorDetail.connectToProject')}
        </Link>}
    </div>}
    {!view && error === undefined && <p role="status" className="text-sm">{t('evaluation.customEvaluatorWorkspace.loadingVersions')}</p>}
    {view && <>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        <ChoiceSelect className="h-8 min-w-28 text-xs" label={t(copy + 'evaluatorVersion')} value={view.selected.id}
          options={view.versions.map(item => ({ value: item.id,
            label: 'v' + item.version + (item.version === view.publishedVersion ? t(copy + 'publishedVersion') : '') }))}
          onValueChange={next => router.push(base + encodeURIComponent(id) + '?' + new URLSearchParams({ custom: '1', version: next }))} />
        {versionNote && <p className="whitespace-pre-wrap break-words text-foreground-muted">{versionNote}</p>}
        {view.readOnly && <p className="text-foreground-muted">{t(copy + 'historicalVersionReadOnly')}</p>}
        <EvaluatorVersionComparison projectId={projectId} id={id} view={view} />
      </div>
      <EvaluatorEditor key={view.selected.id + ':' + view.publishedVersion} projectId={projectId} editing
        firstPublication={view.publishedVersion === undefined} readOnly={view.readOnly}
        initial={view.selected.evaluator} version={view.selected.id} onSave={async (item, note, signal) => {
          await api.publish(projectId, id, item, view, note, signal);
          if (!signal.aborted) router.replace('/metrics');
        }} />
    </>}
  </div>;
}

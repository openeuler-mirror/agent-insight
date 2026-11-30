'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api/observation';
import {
  createCustomEvaluatorApi, evaluatorVariables,
  type CustomEvaluator, type EvaluatorSkill, type EvaluatorVersionView,
} from '@/lib/api/custom-evaluators';
import type { OptimizationSkill } from '@/lib/api/optimization';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import { useI18n } from '@/i18n/provider';

const api = createCustomEvaluatorApi();
const optimization = createSkillLibraryClient();
const field = 'w-full rounded-md border border-border bg-background p-2 text-sm';
const cardClass = 'space-y-3 rounded-md border border-border p-4 text-sm';
const base = '/metrics/evaluators/';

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

function EvaluatorEditor({ projectId, initial, editing, version, readOnly = false, onSave }: {
  projectId: string;
  initial: CustomEvaluator;
  editing: boolean;
  version?: string;
  readOnly?: boolean;
  onSave: (evaluator: CustomEvaluator, note: string, signal: AbortSignal) => Promise<void>;
}) {
  const { t } = useI18n();
  const request = useWrite();
  const [draft, setDraft] = useState(initial);
  const [note, setNote] = useState('');
  const [inputError, setInputError] = useState('');
  const llm = draft.llmConfig;
  const code = draft.codeConfig;
  const points = draft.pointsDef ?? [];
  return <form className={cardClass} onSubmit={event => {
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
    <fieldset disabled={readOnly || request.busy} className="space-y-3">
      <label className="block">{t('evaluation.customEvaluatorWorkspace.name')}<Input value={draft.name} maxLength={64} required onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label className="block">{t('evaluation.customEvaluatorWorkspace.description')}<Input value={draft.description} maxLength={200} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
      <label className="block">{t('evaluation.customEvaluatorWorkspace.category')}<select className={field} value={draft.category} disabled={editing}
        onChange={event => setDraft({ ...draft, category: event.target.value === 'traj' ? 'traj' : 'res' })}>
        <option value="res">{t('evaluation.customEvaluatorWorkspace.resultEvaluation')}</option><option value="traj">{t('evaluation.customEvaluatorWorkspace.trajectoryEvaluation')}</option>
      </select></label>
      {llm && <>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.systemPrompt')}<textarea className={field} rows={8} required value={llm.systemPrompt}
          onChange={event => setDraft({ ...draft, llmConfig: { ...llm, systemPrompt: event.target.value } })} /></label>
        {llm.userPrompt !== undefined && <label className="block">{t('evaluation.customEvaluatorWorkspace.userPrompt')}<textarea className={field} value={llm.userPrompt}
          onChange={event => setDraft({ ...draft, llmConfig: { ...llm, userPrompt: event.target.value } })} /></label>}
        <div className="flex flex-wrap gap-1" aria-label={t('evaluation.customEvaluatorWorkspace.availablePromptVariables')}>
          {evaluatorVariables.map(name => <Button variant="outline" size="sm" type="button" key={name}
            onClick={() => setDraft({ ...draft, llmConfig: { ...llm, systemPrompt: llm.systemPrompt + '{{' + name + '}}' } })}>
            {'{{' + name + '}}'}
          </Button>)}
        </div>
        <section className="space-y-2">
          <h3 className="font-medium">{t('evaluation.customEvaluatorWorkspace.scoringCriteria')}</h3>
          {points.map((point, index) => <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]" key={index}>
            <Input aria-label={t('evaluation.customEvaluatorWorkspace.criterion', { value1: index + 1 })} value={point.label} onChange={event =>
              setDraft({ ...draft, pointsDef: points.map((item, row) => row === index ? { ...item, label: event.target.value } : item) })} />
            <Input aria-label={t('evaluation.customEvaluatorWorkspace.criterionDescription', { value1: index + 1 })} value={point.note ?? ''} onChange={event =>
              setDraft({ ...draft, pointsDef: points.map((item, row) => row === index ? { ...item, note: event.target.value } : item) })} />
            <Button type="button" size="sm" variant="outline" onClick={() =>
              setDraft({ ...draft, pointsDef: points.filter((_, row) => row !== index) })}>{t('evaluation.customEvaluatorWorkspace.remove')}</Button>
          </div>)}
          <Button type="button" size="sm" variant="outline" onClick={() => setDraft({ ...draft, pointsDef: [...points, { label: '' }] })}>{t('evaluation.customEvaluatorWorkspace.addCriterion')}</Button>
        </section>
      </>}
      {code && <>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.programmingLanguage')}<select className={field} value={code.language} onChange={event =>
          setDraft({ ...draft, codeConfig: { ...code, language: event.target.value === 'python' ? 'python' : 'javascript' } })}>
          <option value="python">Python</option><option value="javascript">JavaScript</option>
        </select></label>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.scoringMethod')}<select className={field} value={code.scoreMode === 'pass-fail' ? 'pass-fail' : '0-100'} onChange={event =>
          setDraft({ ...draft, codeConfig: { ...code, scoreMode: event.target.value === 'pass-fail' ? 'pass-fail' : '0-100' } })}>
          <option value="0-100">0–100</option><option value="pass-fail">{t('evaluation.customEvaluatorWorkspace.passFail')}</option>
        </select></label>
        <label className="block">{t('evaluation.customEvaluatorWorkspace.evaluationCode')}<textarea className={field} rows={8} required value={code.sourceCode}
          onChange={event => setDraft({ ...draft, codeConfig: { ...code, sourceCode: event.target.value } })} /></label>
      </>}
    </fieldset>
    {llm && <EvaluatorSkills projectId={projectId} evaluatorId={editing ? initial.id : undefined} version={version}
      skills={llm.skills ?? []} disabled={readOnly || request.busy} onChange={skills => setDraft({ ...draft, llmConfig: { ...llm, skills } })} />}
    {(inputError || request.error) && <p role="alert" className="text-error">{inputError || request.error}</p>}
    {!readOnly && <>
      {editing && <label className="block">{t('evaluation.customEvaluatorWorkspace.releaseNotes')}<Input value={note} maxLength={200} onChange={event => setNote(event.target.value)} /></label>}
      <Button size="sm" type="submit" disabled={request.busy}>{editing ? t('evaluation.customEvaluatorWorkspace.saveAndPublishNewVersion') : t('evaluation.customEvaluatorWorkspace.createEvaluator')}</Button>
    </>}
  </form>;
}

export function CustomEvaluatorCatalog({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [collection, setCollection] = useState<Awaited<ReturnType<typeof api.list>>>();
  const [draft, setDraft] = useState<CustomEvaluator>();
  const [error, setError] = useState('');
  const request = useWrite();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api.list(projectId, controller.signal).then(data => {
      if (!controller.signal.aborted) setCollection(data);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [projectId, open]);

  return <section className={cardClass}>
    <Button variant="outline" type="button" aria-expanded={open} onClick={() => { setError(''); setOpen(value => !value); }}>{t('evaluation.customEvaluatorWorkspace.customEvaluators')}</Button>
    {open && <>
      {(error || request.error) && <p role="alert" className="text-error">{error || request.error}</p>}
      {!collection && !error && <p role="status">{t('evaluation.customEvaluatorWorkspace.loadingCustomEvaluators')}</p>}
      {collection && <>
        <Button size="sm" type="button" onClick={() => setDraft({
          id: 'custom-' + crypto.randomUUID(), name: '', description: '', category: 'res', status: 'draft', evaluatorType: 'LLM',
          llmConfig: { systemPrompt: '' },
        })}>{t('evaluation.customEvaluatorWorkspace.newCustomEvaluator')}</Button>
        {draft && <EvaluatorEditor key={draft.id} projectId={projectId} initial={draft} editing={false} onSave={async (item, _, signal) => {
          const result = await api.replace(projectId, [item, ...collection.evaluators], collection.revision, signal);
          if (!signal.aborted) { setCollection(result); setDraft(undefined); }
        }} />}
        {collection.evaluators.length === 0 && <p className="text-foreground-muted">{t('evaluation.customEvaluatorWorkspace.noCustomEvaluatorsYet')}</p>}
        <ul className="space-y-2">{collection.evaluators.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2">
          <Link className="text-primary hover:underline" href={base + encodeURIComponent(item.id) + '?custom=1'}>{item.name}</Link>
          <span className="text-foreground-muted">{item.status === 'ready' ? t('evaluation.customEvaluatorWorkspace.published') : t('evaluation.customEvaluatorWorkspace.draft')}</span>
          <Button variant="outline" size="sm" type="button" disabled={request.busy} onClick={() => {
            if (window.confirm(t('evaluation.customEvaluatorWorkspace.deleteEvaluator', { name: item.name }))) void request.run(async signal => {
              const next = await api.replace(projectId, collection.evaluators.filter(other => other.id !== item.id), collection.revision, signal);
              if (!signal.aborted) setCollection(next);
            });
          }}>{t('common.delete')}</Button>
        </li>)}</ul>
      </>}
    </>}
  </section>;
}

export function CustomEvaluatorDetail({ projectId, id, version }: { projectId: string; id: string; version?: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [view, setView] = useState<EvaluatorVersionView>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setView(undefined);
    api.readVersion(projectId, id, version, controller.signal).then(result => {
      if (!controller.signal.aborted) setView(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [projectId, id, version]);

  return <>
    <Link href="/metrics" className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.customEvaluatorWorkspace.backToEvaluators')}</Link>
    <PageHeader title={view?.selected.evaluator.name ?? t('evaluation.customEvaluatorWorkspace.customEvaluators')} description={id} />
    {error && <p role="alert" className="mb-3 text-sm text-error">{error}</p>}
    {!view && !error && <p role="status" className="text-sm">{t('evaluation.customEvaluatorWorkspace.loadingVersions')}</p>}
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

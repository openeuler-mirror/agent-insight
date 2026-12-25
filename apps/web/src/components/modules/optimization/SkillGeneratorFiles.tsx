'use client';

import { useI18n } from '@/i18n/provider';
import { createUiError } from '@/i18n/client-message';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Quote, RefreshCw, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import './skill-optimization-catalog.css';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { createSkillWorkflowApi, type GeneratorSession, type WorkspaceFileContent } from '@/lib/api/modules/optimization/skill-workflows';
import { downloadBlob } from '@/lib/shared/client/download-blob';
import type { SkillFileReference } from '@/lib/modules/optimization/skill-file-references';
import { SkillFileIcon, SkillWorkspaceExplorer, SkillWorkspaceMarkdown } from './SkillWorkspaceFileParts';
import { SkillWorkspaceCodeEditor } from './SkillWorkspaceCodeEditor';

const api = createSkillWorkflowApi();
type Act = (run: (signal: AbortSignal) => Promise<void>, refreshSession?: boolean) => Promise<void>;
type DraftSavers = RefObject<Map<string, (signal: AbortSignal) => Promise<void>>>;
type FileEditorProps = {
  projectId: string;
  threadId: string;
  busy: boolean;
  act: Act;
  onDirty: (path: string, dirty: boolean) => void;
  onReference: (reference: SkillFileReference) => void;
  active: boolean;
  toolbar: HTMLDivElement | null;
  draftSavers: DraftSavers;
};

function fileName(path: string) {
  return path.split('/').at(-1)?.replace(/[<>:"\\|?*\u0000-\u001f\u007f]/u, '_') || 'file';
}

function WorkspaceFile({ file, projectId, threadId, busy, act, onDirty, onReference, active, toolbar,
  draftSavers, onReload }: FileEditorProps & { file: WorkspaceFileContent; onReload: () => void }) {
  const { localeTag, t } = useI18n();
  const [value, setValue] = useState(file.content);
  const latestValue = useRef(file.content);
  const [autoSaving, setAutoSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [selection, setSelection] = useState<SkillFileReference>();
  const isMarkdown = file.isText && file.path.toLowerCase().endsWith('.md');
  const [previewMarkdown, setPreviewMarkdown] = useState(isMarkdown);
  const [saved, setSaved] = useState({ content: file.content, modifiedAt: file.modified_at });
  const dirty = file.isText && value !== saved.content;

  useEffect(() => { if (!active) setSelection(undefined); }, [active]);

  function changeContent(nextValue: string) {
    setSelection(undefined);
    latestValue.current = nextValue;
    setValue(nextValue);
    onDirty(file.path, nextValue !== saved.content);
  }

  const saveDraft = useCallback(async (signal: AbortSignal) => {
    try {
      const next = await api.saveFile(projectId, threadId, file.path, value, saved.modifiedAt, signal);
      if (!signal.aborted) {
        setSaved({ content: value, modifiedAt: next.modified_at });
        onDirty(file.path, latestValue.current !== value);
        setSaveFailed(false);
      }
    } catch (error) {
      if (!signal.aborted) setSaveFailed(true);
      throw error;
    }
  }, [projectId, threadId, file.path, value, saved.modifiedAt, onDirty]);

  useEffect(() => {
    if (!dirty || busy || saveFailed) return;
    const handle = window.setTimeout(() => {
      void act(async signal => {
        setAutoSaving(true);
        try {
          await saveDraft(signal);
        } finally {
          if (!signal.aborted) setAutoSaving(false);
        }
      }, false);
    }, 800);
    return () => window.clearTimeout(handle);
  }, [act, busy, dirty, saveDraft, saveFailed]);

  useEffect(() => {
    if (!dirty) return;
    const registered = draftSavers.current;
    registered.set(file.path, saveDraft);
    return () => { registered.delete(file.path); };
  }, [dirty, draftSavers, file.path, saveDraft]);

  const modeLabel = t(previewMarkdown ? 'common.edit' : 'evaluation.benchmarkResultView.preview');
  return <section className="flex min-h-0 flex-1 flex-col" aria-label={t('optimization.skillGeneratorFiles.filePreview')}>
    {isMarkdown && active && toolbar && createPortal(
      <Button type="button" size="sm" variant="outline" disabled={busy} className="h-7 px-2 text-xs"
        onClick={() => { setPreviewMarkdown(value => !value); setSelection(undefined); }}>{modeLabel}</Button>, toolbar)}
    {!previewMarkdown && <div className="flex flex-wrap items-center justify-end gap-1 border-b border-border bg-background-secondary p-2">
      {file.isText && <Button type="button" size="sm" variant="ghost" disabled={busy || !selection}
        onMouseDown={event => event.preventDefault()} onClick={() => { if (selection) { onReference(selection); setSelection(undefined); } }}>
        <Quote size={14} aria-hidden />{t('optimization.parity.quoteSelection')}
      </Button>}
      {file.isText && <Button type="button" size="sm" disabled={busy || !dirty}
        onClick={() => void act(saveDraft, false)}>{t('optimization.skillGeneratorFiles.saveFile')}</Button>}
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void act(async signal => {
        const artifact = await api.downloadFile(projectId, threadId, file.path, signal);
        if (!signal.aborted) downloadBlob(artifact, fileName(file.path));
      }, false)}>{t('optimization.skillGeneratorFiles.downloadFile')}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onReload}>{t('optimization.skillGeneratorFiles.reloadFile')}</Button>
    </div>}
    <div className="flex min-h-0 flex-1 flex-col px-3">
      {active && (file.isText ? (previewMarkdown ? <SkillWorkspaceMarkdown content={value}
        onQuote={active && !busy ? reference => onReference({ path: file.path, ...reference }) : undefined} /> : <SkillWorkspaceCodeEditor path={file.path} sessionId={threadId} value={value} readOnly={busy && !autoSaving}
        canQuote={active && !busy} onChange={changeContent} onSelection={setSelection} onQuote={reference => {
          onReference(reference);
          setSelection(undefined);
        }} />) : <p className="text-sm text-foreground-muted">{t('optimization.skillGeneratorFiles.binaryFile') + ' '}{file.size.toLocaleString(localeTag)}{' ' + t('optimization.skillGeneratorFiles.bytesDownloadToView')}</p>)}
      {!previewMarkdown && <time dateTime={saved.modifiedAt} className="block px-1 py-2 text-xs text-foreground-muted">{t('optimization.skillGeneratorFiles.updated') + ' '}{new Date(saved.modifiedAt).toLocaleString(localeTag)}</time>}
    </div>
  </section>;
}

function FileEditorTab(props: FileEditorProps & { path: string; dirty: boolean }) {
  const { projectId, threadId, path, busy, dirty, act, onDirty } = props;
  const { t } = useI18n();
  const [revision, refresh] = useState(0);
  const [error, setError] = useState<{ error: unknown }>();
  const state = useInsightRead(useCallback(async (signal: AbortSignal) => {
    const info = await api.fileInfo(projectId, threadId, path, signal);
    if (info.path !== path || info.isDirectory) throw createUiError('optimization.skillGeneratorFiles.selectAFileToPreview');
    const content = await api.fileContent(projectId, threadId, path, signal);
    if (content.path !== path || typeof content.content !== 'string' || typeof content.modified_at !== 'string') {
      throw createUiError('optimization.skillGeneratorFiles.theServiceReturnedContentForADifferentFile');
    }
    return content;
  }, [projectId, threadId, path, revision]));

  const actOnFile: Act = useCallback(async (run, refreshSession) => {
    await act(async signal => {
      setError(undefined);
      try {
        await run(signal);
      } catch (error) {
        if (!signal.aborted) setError({ error });
      }
    }, refreshSession);
  }, [act]);

  function reload() {
    if (dirty && !window.confirm(t('optimization.skillGeneratorFiles.thisFileHasUnsavedChangesDiscardThemAnd'))) return;
    setError(undefined);
    onDirty(path, false);
    refresh(value => value + 1);
  }

  return <>
    {error && <InsightReadState state={error} loading="" />}
    <InsightReadState state={state} loading={t('optimization.skillGeneratorFiles.loadingFile')} />
    {state?.data && <WorkspaceFile key={revision} {...props} file={state.data} act={actOnFile} onReload={reload} />}
    {state?.error !== undefined && <Button type="button" size="sm" variant="ghost" disabled={busy}
      onClick={reload}>{t('optimization.skillGeneratorFiles.reloadFile')}</Button>}
  </>;
}

export function SkillGeneratorFiles({ projectId, threadId, title, files, previewRequest, busy, act, onClose, onRefresh,
  onDirtyChange, onReference, onPublish, published, resizeHandle }: {
  projectId: string;
  threadId: string;
  title: string;
  files: GeneratorSession['files'];
  previewRequest: number;
  busy: boolean;
  act: Act;
  onClose: () => void;
  onRefresh: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onReference: (reference: SkillFileReference) => void;
  onPublish: (signal: AbortSignal) => Promise<void>;
  published: ReactNode;
  resizeHandle: ReactNode;
}) {
  const { t } = useI18n();
  const idPrefix = useId();
  const [paths, setPaths] = useState<string[]>([]);
  const [active, setActive] = useState('');
  const [dirtyPaths, setDirtyPaths] = useState(() => new Set<string>());
  const draftSavers = useRef(new Map<string, (signal: AbortSignal) => Promise<void>>());
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [publishing, setPublishing] = useState(false);
  const hasDirtyFiles = dirtyPaths.size > 0;
  useEffect(() => { onDirtyChange(hasDirtyFiles); }, [hasDirtyFiles, onDirtyChange]);
  const requested = useRef(previewRequest);
  const filePaths = files.map(file => file.path);
  const mainFile = filePaths.find(path => path.endsWith('/SKILL.md')) ?? filePaths[0];

  function select(path: string) {
    setPaths(current => current.includes(path) ? current : [...current, path]);
    setActive(path);
  }

  useEffect(() => {
    if (requested.current === previewRequest) return;
    requested.current = previewRequest;
    if (!active && mainFile) select(mainFile);
  }, [previewRequest, active, mainFile]);

  function tabId(path: string) {
    return idPrefix + '-tab-' + encodeURIComponent(path);
  }

  function activate(path: string) {
    setActive(path);
    document.getElementById(tabId(path))?.focus();
  }

  const markDirty = useCallback((path: string, value: boolean) => {
    setDirtyPaths(previous => {
      if (previous.has(path) === value) return previous;
      const next = new Set(previous);
      if (value) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  function publish() {
    void act(async signal => {
      setPublishing(true);
      try {
        const pending = [...dirtyPaths].map(path => ({ path, save: draftSavers.current.get(path) }));
        for (const { path, save } of pending) {
          signal.throwIfAborted();
          try {
            if (!save) throw createUiError('optimization.skillGeneratorFiles.unsavedFileUnavailable');
            await save(signal);
          } catch (error) {
            if (!signal.aborted) activate(path);
            throw error;
          }
        }
        signal.throwIfAborted();
        await onPublish(signal);
      } finally {
        if (!signal.aborted) setPublishing(false);
      }
    });
  }

  function removeTab(path: string) {
    const index = paths.indexOf(path);
    const next = paths.filter(item => item !== path);
    const fallback = next[index] ?? next[index - 1] ?? '';
    markDirty(path, false);
    setPaths(next);
    setActive(current => current === path ? fallback : current);
    if (!fallback) onClose();
    else {
      const selected = paths.find(item => document.getElementById(tabId(item))?.getAttribute('aria-selected') === 'true');
      document.getElementById(tabId(selected === path ? fallback : selected ?? fallback))?.focus();
    }
  }

  function close(path: string) {
    if (!dirtyPaths.has(path)) {
      removeTab(path);
      return;
    }
    void act(async signal => {
      const save = draftSavers.current.get(path);
      if (!save) throw createUiError('optimization.skillGeneratorFiles.unsavedFileUnavailable');
      await save(signal);
      if (!signal.aborted) removeTab(path);
    }, false);
  }

  return <section className="flex min-h-80 flex-1 flex-col" aria-label={t('optimization.skillGeneratorFiles.sessionFiles')}>
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside className="file-tree-panel shrink-0">
        <div className="panel-header min-h-10 px-2 py-1.5">
          <h3 className="truncate text-xs font-semibold">{t('optimization.skillGeneratorFiles.explorer')}</h3>
          <Button type="button" size="icon" variant="ghost" disabled={busy} className="size-6 shrink-0"
            aria-label={t('optimization.skillGeneratorFiles.refreshFileList')} title={t('optimization.skillGeneratorFiles.refreshFileList')}
            onClick={onRefresh}><RefreshCw className="size-3" aria-hidden />
            <span className="sr-only">{t('optimization.skillGeneratorFiles.refreshFileList')}</span>
          </Button>
        </div>
        <div className="p-1.5">
          <SkillWorkspaceExplorer paths={filePaths} active={active} select={select} busy={busy} />
        </div>
      </aside>
      {resizeHandle}
      <div className="editor-panel flex min-w-0 flex-1 flex-col">
        <div className="generator-file-toolbar flex min-h-10 flex-wrap items-center gap-2 border-b border-border px-2 py-1.5">
          <div className="mr-auto flex min-w-0 items-center gap-1 text-xs text-foreground-secondary">
            <SkillFileIcon name={active || 'SKILL.md'} />
            <span className="truncate" title={active || title}>{active ? active.replace(/^\/workspace\//u, '').split('/').join(' / ') : title}</span>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <div ref={setToolbar} className="empty:hidden" />
            <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void act(async signal => {
              const archive = await api.downloadSession(projectId, threadId, signal);
              if (!signal.aborted) downloadBlob(archive, (fileName(title).replace(/[. ]+$/u, '') || 'skill') + '.zip');
            }, false)}>{t('optimization.skillGeneratorFiles.downloadArchive')}</Button>
            <Button type="button" size="sm" className="h-7 px-2 text-xs" disabled={busy || !filePaths.some(path => path.split('/').at(-1) === 'SKILL.md')}
              onClick={publish}>{t(publishing ? 'optimization.skillGeneratorFiles.publishing' : 'optimization.skillGeneratorFiles.saveAndPublish')}</Button>
            <Button type="button" size="icon" variant="ghost" className="size-7" aria-label={t('optimization.skillGenerator.closePreview')}
              title={t('optimization.skillGenerator.closePreview')} onClick={onClose}><X size={14} aria-hidden /></Button>
          </div>
        </div>
        {published}
        {paths.length > 0 && <div role="tablist" aria-label={t('optimization.skillGeneratorFiles.openFiles')}
          className="flex min-w-0 overflow-x-auto border-b border-border bg-background-secondary">
          {paths.map((path, index) => <div key={path} className={'flex shrink-0 items-center gap-1 border-r border-b-2 border-r-border pl-2 pr-1 ' +
            (path === active ? 'border-b-primary bg-card text-foreground' : 'border-b-transparent text-foreground-secondary')}>
            <button type="button" role="tab" id={tabId(path)} aria-controls={tabId(path) + '-panel'}
              aria-selected={path === active} tabIndex={path === active ? 0 : -1} title={path}
              className="flex min-w-0 items-center gap-1 px-1 py-2 text-xs font-medium" onClick={() => setActive(path)}
              onKeyDown={event => {
                switch (event.key) {
                  case 'Home': activate(paths[0]); break;
                  case 'End': activate(paths[paths.length - 1]); break;
                  case 'ArrowLeft': activate(paths[(index + paths.length - 1) % paths.length]); break;
                  case 'ArrowRight': activate(paths[(index + 1) % paths.length]); break;
                  case 'Delete':
                    if (!busy) close(path);
                    break;
                  default: return;
                }
                event.preventDefault();
              }}>
              <SkillFileIcon name={path} /><span className="max-w-40 truncate">{fileName(path)}</span>
              {dirtyPaths.has(path) && <span aria-label={t('optimization.skillGeneratorFiles.unsavedChanges')} className="text-warning">•</span>}
            </button>
            <Button type="button" size="icon" variant="ghost" disabled={busy} className="size-6 shrink-0"
              aria-label={t('optimization.skillGeneratorFiles.closeFile', { name: fileName(path) })}
              onClick={() => close(path)}><X size={13} aria-hidden /></Button>
          </div>)}
        </div>}
        {paths.map(path => <div key={path} role="tabpanel" id={tabId(path) + '-panel'} aria-labelledby={tabId(path)}
          className={path === active ? 'flex min-h-0 flex-1 flex-col' : undefined} hidden={path !== active}>
          <FileEditorTab projectId={projectId} threadId={threadId} path={path} busy={busy}
            dirty={dirtyPaths.has(path)} active={path === active} toolbar={toolbar} draftSavers={draftSavers}
            act={act} onDirty={markDirty} onReference={onReference} />
        </div>)}
        {!active && <p className="p-6 text-center text-xs text-foreground-muted">{t('optimization.skillGeneratorFiles.chooseFile')}</p>}
      </div>
    </div>
  </section>;
}

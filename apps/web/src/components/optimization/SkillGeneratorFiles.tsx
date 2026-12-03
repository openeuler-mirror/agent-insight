'use client';

import { useI18n } from '@/i18n/provider';
import { useCallback, useState, type SyntheticEvent } from 'react';
import { ChevronLeft, FileText, FolderClosed, Quote } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './skill-optimization-catalog.css';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { Button } from '@/components/ui/button';
import { createSkillWorkflowApi, type WorkspaceFileContent } from '@/lib/api/skill-workflows';
import { downloadBlob } from '@/lib/client/download-blob';
import { skillFileReference, type SkillFileReference } from '@/lib/optimization/skill-file-references';

const api = createSkillWorkflowApi();
const root = '/workspace';
type Act = (run: (signal: AbortSignal) => Promise<void>, refreshSession?: boolean) => Promise<void>;

function fileName(path: string) {
  return path.split('/').at(-1)?.replace(/[<>:"\\|?*\u0000-\u001f\u007f]/u, '_') || 'file';
}

function WorkspaceFile({ file, projectId, threadId, busy, act, refreshList, onDirty, onReference }: {
  file: WorkspaceFileContent;
  projectId: string;
  threadId: string;
  busy: boolean;
  act: Act;
  refreshList: () => void;
  onDirty: (dirty: boolean) => void;
  onReference: (reference: SkillFileReference) => void;
}) {
  const { localeTag, t } = useI18n();
  const [value, setValue] = useState(file.content);
  const [selection, setSelection] = useState<SkillFileReference>();
  const isMarkdown = file.isText && file.path.toLowerCase().endsWith('.md');
  const [previewMarkdown, setPreviewMarkdown] = useState(isMarkdown);
  const [saved, setSaved] = useState({ content: file.content, modifiedAt: file.modified_at });
  const dirty = file.isText && value !== saved.content;

  function captureSelection(event: SyntheticEvent<HTMLTextAreaElement>) {
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    setSelection(skillFileReference(file.path, value, selectionStart, selectionEnd));
  }

  return <section className="flex min-h-0 flex-col gap-2" aria-label={t('optimization.skillGeneratorFiles.filePreview')}>
    <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background-secondary p-2">
      <span className="mr-auto min-w-0 break-all px-1 font-mono text-xs">{fileName(file.path)}{dirty && ' ●'}</span>
      {isMarkdown && <>
        <Button type="button" size="sm" variant={previewMarkdown ? 'default' : 'ghost'} aria-pressed={previewMarkdown}
          onClick={() => { setPreviewMarkdown(true); setSelection(undefined); }}>{t('evaluation.benchmarkResultView.preview')}</Button>
        <Button type="button" size="sm" variant={!previewMarkdown ? 'default' : 'ghost'} aria-pressed={!previewMarkdown}
          onClick={() => setPreviewMarkdown(false)}>{t('common.edit')}</Button>
      </>}
      {file.isText && !previewMarkdown && <Button type="button" size="sm" variant="ghost" disabled={busy || !selection}
        onMouseDown={event => event.preventDefault()} onClick={() => { if (selection) { onReference(selection); setSelection(undefined); } }}>
        <Quote size={14} aria-hidden />{t('optimization.parity.quoteSelection')}
      </Button>}
      {file.isText && <Button size="sm" disabled={busy || !dirty} onClick={() => void act(async signal => {
        const next = await api.saveFile(projectId, threadId, file.path, value, saved.modifiedAt, signal);
        if (!signal.aborted) {
          setSaved({ content: value, modifiedAt: next.modified_at });
          onDirty(false);
          refreshList();
        }
      }, false)}>{t('optimization.skillGeneratorFiles.saveFile')}</Button>}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async signal => {
        const artifact = await api.downloadFile(projectId, threadId, file.path, signal);
        if (!signal.aborted) downloadBlob(artifact, fileName(file.path));
      }, false)}>{t('optimization.skillGeneratorFiles.downloadFile')}</Button>
    </div>
    <div className="min-h-0 px-3">
      {file.isText ? (previewMarkdown ? <div className="skopt-fp-md" aria-label={t('optimization.skillGeneratorFiles.filePreview')}>
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{value}</ReactMarkdown>
      </div> : <label className="grid gap-1 text-sm">
        <span className="sr-only">{t('optimization.skillGeneratorFiles.fileContent')}</span>
        <textarea rows={14} className="min-h-60 w-full rounded-md border border-input bg-background p-2 font-mono text-sm"
          value={value} disabled={busy} onSelect={captureSelection}
          onMouseUp={captureSelection} onKeyUp={captureSelection} onChange={event => {
            setSelection(undefined);
            setValue(event.target.value);
            onDirty(event.target.value !== saved.content);
          }} />
      </label>) : <p className="text-sm text-foreground-muted">{t('optimization.skillGeneratorFiles.binaryFile') + ' '}{file.size.toLocaleString(localeTag)}{' ' + t('optimization.skillGeneratorFiles.bytesDownloadToView')}</p>}
      <time dateTime={saved.modifiedAt} className="block px-1 py-2 text-xs text-foreground-muted">{t('optimization.skillGeneratorFiles.updated') + ' '}{new Date(saved.modifiedAt).toLocaleString(localeTag)}</time>
    </div>
  </section>;
}

export function SkillGeneratorFiles({ projectId, threadId, title, revision, busy, act, onDirtyChange, onReference }: {
  projectId: string;
  threadId: string;
  title: string;
  revision: number;
  busy: boolean;
  act: Act;
  onDirtyChange: (dirty: boolean) => void;
  onReference: (reference: SkillFileReference) => void;
}) {
  const { t } = useI18n();
  const [folder, setFolder] = useState(root);
  const [path, setPath] = useState('');
  const [dirty, setDirty] = useState(false);
  const [listRevision, refreshList] = useState(0);
  const [fileRevision, refreshFile] = useState(0);

  const directory = useInsightRead(useCallback(async (signal: AbortSignal) => {
    const result = await api.listFiles(projectId, threadId, folder, signal);
    if (result.path !== folder || !Array.isArray(result.items)) {
      throw new Error(t('optimization.skillGeneratorFiles.theServiceReturnedADifferentWorkspaceDirectory'));
    }
    return result;
  }, [projectId, threadId, folder, revision, listRevision]));
  const selected = useInsightRead(useCallback(async (signal: AbortSignal) => {
    const info = await api.fileInfo(projectId, threadId, path, signal);
    if (info.path !== path || info.isDirectory) throw new Error(t('optimization.skillGeneratorFiles.selectAFileToPreview'));
    const content = await api.fileContent(projectId, threadId, path, signal);
    if (content.path !== path || typeof content.content !== 'string' || typeof content.modified_at !== 'string') {
      throw new Error(t('optimization.skillGeneratorFiles.theServiceReturnedContentForADifferentFile'));
    }
    return content;
  }, [projectId, threadId, path, fileRevision]), !!path);

  function allowChange() {
    return !dirty || window.confirm(t('optimization.skillGeneratorFiles.thisFileHasUnsavedChangesDiscardThemAnd'));
  }

  function changeDirty(value: boolean) {
    setDirty(value);
    onDirtyChange(value);
  }

  function open(target: string, isDirectory: boolean) {
    if (!allowChange()) return;
    changeDirty(false);
    if (isDirectory) {
      setPath('');
      setFolder(target);
    } else {
      setPath(target);
      refreshFile(value => value + 1);
    }
  }

  return <section className="flex min-h-80 flex-1 flex-col" aria-label={t('optimization.skillGeneratorFiles.sessionFiles')}>
    <div className="flex flex-wrap gap-2 border-b border-border bg-card px-3 py-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async signal => {
        const archive = await api.downloadSession(projectId, threadId, signal);
        if (!signal.aborted) {
          downloadBlob(archive, (fileName(title).replace(/[. ]+$/u, '') || 'skill') + '.zip');
        }
      }, false)}>{t('optimization.skillGeneratorFiles.downloadSessionZip')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => refreshList(value => value + 1)}>{t('optimization.skillGeneratorFiles.refreshFileList')}</Button>
    </div>
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside className="file-tree-panel w-1/3 max-w-60 shrink-0">
        <div className="flex min-h-10 items-center gap-1 border-b border-border px-2 py-1.5">
          {folder !== root && <Button size="icon" variant="ghost" className="size-7"
            aria-label={t('optimization.skillGeneratorFiles.upOneLevel')} disabled={busy}
            onClick={() => open(folder.slice(0, folder.lastIndexOf('/')), true)}><ChevronLeft size={15} aria-hidden /></Button>}
          <p className="min-w-0 truncate font-mono text-xs text-foreground-muted" title={folder}>{folder}</p>
        </div>
        <InsightReadState state={directory} loading={t('optimization.skillGeneratorFiles.loadingWorkspaceFiles')} />
        {directory?.data?.items.length === 0 && <p className="p-3 text-xs text-foreground-muted">{t('optimization.skillGeneratorFiles.thisDirectoryIsEmpty')}</p>}
        {!!directory?.data?.items.length && <ul className="space-y-0.5 p-1.5">{directory.data.items.map(item => {
          const Icon = item.type === 'dir' ? FolderClosed : FileText;
          return <li key={item.path}>
            <button type="button" disabled={busy} aria-pressed={path === item.path} title={item.path}
              className="flex min-w-0 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-card aria-pressed:bg-primary-subtle aria-pressed:text-primary"
              onClick={() => open(item.path, item.type === 'dir')}>
              <Icon size={14} className="shrink-0" aria-hidden /><span className="truncate">{item.name}</span>
            </button>
          </li>;
        })}</ul>}
      </aside>
      <div className="editor-panel min-w-0 flex-1">
        {path ? <>
          <div className="flex items-center justify-between gap-2 px-3 py-1.5">
            <h3 className="text-xs font-medium">{t('optimization.skillGeneratorFiles.previewAndEdit')}</h3>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
              if (allowChange()) {
                changeDirty(false);
                refreshFile(value => value + 1);
              }
            }}>{t('optimization.skillGeneratorFiles.reloadFile')}</Button>
          </div>
          <InsightReadState state={selected} loading={t('optimization.skillGeneratorFiles.loadingFile')} />
          {selected?.data && <WorkspaceFile key={JSON.stringify([path, fileRevision])} file={selected.data} projectId={projectId} threadId={threadId}
            busy={busy} act={act} refreshList={() => refreshList(value => value + 1)} onDirty={changeDirty} onReference={onReference} />}
        </> : <p className="p-6 text-center text-xs text-foreground-muted">{t('optimization.skillGeneratorFiles.filePreview')}</p>}
      </div>
    </div>
  </section>;
}

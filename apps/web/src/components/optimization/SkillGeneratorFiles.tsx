'use client';

import { useI18n } from '@/i18n/provider';
import { useCallback, useState } from 'react';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { Button } from '@/components/ui/button';
import { createSkillWorkflowApi, type WorkspaceFileContent } from '@/lib/api/skill-workflows';
import { downloadBlob } from '@/lib/client/download-blob';

const api = createSkillWorkflowApi();
const root = '/workspace';
type Act = (run: (signal: AbortSignal) => Promise<void>, refreshSession?: boolean) => Promise<void>;

function fileName(path: string) {
  return path.split('/').at(-1)?.replace(/[<>:"\\|?*\u0000-\u001f\u007f]/u, '_') || 'file';
}

function WorkspaceFile({ file, projectId, threadId, busy, act, refreshList, onDirty }: {
  file: WorkspaceFileContent;
  projectId: string;
  threadId: string;
  busy: boolean;
  act: Act;
  refreshList: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const { localeTag, t } = useI18n();
  const [value, setValue] = useState(file.content);
  const [saved, setSaved] = useState({ content: file.content, modifiedAt: file.modified_at });
  const dirty = file.isText && value !== saved.content;

  return <section className="space-y-2 rounded-md border border-border p-3" aria-label={t('optimization.skillGeneratorFiles.filePreview')}>
    <p className="break-all font-mono text-sm">{file.path}</p>
    {file.isText ? <label className="grid gap-1 text-sm">{t('optimization.skillGeneratorFiles.fileContent')}<textarea rows={10} className="w-full rounded-md border border-input bg-background p-2 font-mono text-sm"
        value={value} disabled={busy} onChange={event => {
          setValue(event.target.value);
          onDirty(event.target.value !== saved.content);
        }} />
    </label> : <p className="text-sm text-foreground-muted">{t('optimization.skillGeneratorFiles.binaryFile') + ' '}{file.size.toLocaleString(localeTag)}{' ' + t('optimization.skillGeneratorFiles.bytesDownloadToView')}</p>}
    <div className="flex flex-wrap items-center gap-2">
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
      <time dateTime={saved.modifiedAt} className="text-xs text-foreground-muted">{t('optimization.skillGeneratorFiles.updated') + ' '}{new Date(saved.modifiedAt).toLocaleString(localeTag)}
      </time>
    </div>
  </section>;
}

export function SkillGeneratorFiles({ projectId, threadId, title, revision, busy, act, onDirtyChange }: {
  projectId: string;
  threadId: string;
  title: string;
  revision: number;
  busy: boolean;
  act: Act;
  onDirtyChange: (dirty: boolean) => void;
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

  return <section className="space-y-3" aria-label={t('optimization.skillGeneratorFiles.sessionFiles')}>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(async signal => {
        const archive = await api.downloadSession(projectId, threadId, signal);
        if (!signal.aborted) {
          downloadBlob(archive, (fileName(title).replace(/[. ]+$/u, '') || 'skill') + '.zip');
        }
      }, false)}>{t('optimization.skillGeneratorFiles.downloadSessionZip')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => refreshList(value => value + 1)}>{t('optimization.skillGeneratorFiles.refreshFileList')}</Button>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {folder !== root && <Button size="sm" variant="outline" disabled={busy}
        onClick={() => open(folder.slice(0, folder.lastIndexOf('/')), true)}>{t('optimization.skillGeneratorFiles.upOneLevel')}</Button>}
      <p className="min-w-0 break-all font-mono text-sm text-foreground-muted">{folder}</p>
    </div>
    <InsightReadState state={directory} loading={t('optimization.skillGeneratorFiles.loadingWorkspaceFiles')} />
    {directory?.data?.items.length === 0 && <p className="text-sm text-foreground-muted">{t('optimization.skillGeneratorFiles.thisDirectoryIsEmpty')}</p>}
    {!!directory?.data?.items.length && <ul className="space-y-1">{directory.data.items.map(item => (
      <li key={item.path}>
        <button type="button" disabled={busy} aria-pressed={path === item.path}
          className="w-full break-words rounded-md border border-border p-2 text-left text-sm hover:bg-background-secondary aria-pressed:border-primary"
          onClick={() => open(item.path, item.type === 'dir')}>
          {item.name}{item.type === 'dir' ? ' /' : ''}
        </button>
      </li>
    ))}</ul>}
    {path && <>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{t('optimization.skillGeneratorFiles.previewAndEdit')}</h3>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => {
          if (allowChange()) {
            changeDirty(false);
            refreshFile(value => value + 1);
          }
        }}>{t('optimization.skillGeneratorFiles.reloadFile')}</Button>
      </div>
      <InsightReadState state={selected} loading={t('optimization.skillGeneratorFiles.loadingFile')} />
      {selected?.data && <WorkspaceFile key={JSON.stringify([path, fileRevision])} file={selected.data} projectId={projectId} threadId={threadId}
        busy={busy} act={act} refreshList={() => refreshList(value => value + 1)} onDirty={changeDirty} />}
    </>}
  </section>;
}

'use client';

import { useI18n } from '@/i18n/provider';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { FolderUp, RefreshCw } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { verificationStatusLabel, type OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient, type EnterpriseSyncResult, type EnterpriseSyncStatus, type SkillDirectoryFile } from '@/lib/api/modules/optimization/skill-library';
import { downloadSkillZip } from '@/lib/modules/optimization/download-skill-zip';
import { cn } from '@/lib/shared/utils';
import { optimizationVerificationLabel } from '../../../../lib/modules/optimization/skill-catalog-versions';

const api = createSkillLibraryClient();

function takeDirectoryFiles(input: HTMLInputElement) {
  const files = Array.from(input.files ?? [], file => ({ file, path: file.webkitRelativePath }));
  input.value = '';
  return files;
}

export function SkillDirectoryUpload({ label, submit, disabled, renderTrigger }: {
  label: string;
  submit: (files: readonly SkillDirectoryFile[]) => void;
  disabled: boolean;
  renderTrigger?: (open: () => void) => ReactNode;
}) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={renderTrigger ? undefined : 'flex flex-wrap items-center gap-2'}>
      {renderTrigger ? renderTrigger(() => input.current?.click()) :
        <label className="text-sm font-medium" htmlFor={inputId}>{label}</label>}
      <Input ref={input} id={inputId} type="file" multiple webkitdirectory="" hidden={Boolean(renderTrigger)}
        className={renderTrigger ? 'hidden' : 'max-w-xs'} disabled={disabled}
        onChange={event => {
          const files = takeDirectoryFiles(event.currentTarget);
          if (files.length) submit(files);
        }} />
    </div>
  );
}

export function SkillImport({ projectId, onUploaded }: { projectId: string; onUploaded: (name: string, version: number) => void }) {
  const { t } = useI18n();
  const [uploading, setUploading] = useState(false);
  const [fileCount, setFileCount] = useState(0);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function upload(files: readonly SkillDirectoryFile[]) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setUploading(true);
    setFileCount(files.length);
    setFailure(undefined);
    try {
      const created = await api.upload(projectId, files, undefined, controller.signal);
      if (!controller.signal.aborted) onUploaded(created.name, created.version);
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setUploading(false);
    }
  }

  return (
    <section className="space-y-3">
      <ul className="list-inside list-disc space-y-0.5 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-foreground-secondary">
        <li>{t('skills.skillLibraryActions.uploadFolderRequirement')}</li>
        <li>{t('skills.skillLibraryActions.uploadFolderName')}</li>
      </ul>
      <Button type="button" size="lg" className="w-full" disabled={uploading} onClick={() => input.current?.click()}>
        <FolderUp className="size-4" aria-hidden />
        {t(uploading ? 'skills.skillLibraryActions.uploadingSkill' : 'skills.skillLibraryActions.chooseFolderAndUpload')}
      </Button>
      <p className="-mt-2 text-center text-[11px] text-foreground-muted">{t('skills.skillLibraryActions.uploadStartsImmediately')}</p>
      <input ref={input} type="file" hidden multiple webkitdirectory="" disabled={uploading} onChange={event => {
        const files = takeDirectoryFiles(event.currentTarget);
        if (files.length) void upload(files);
      }} />
      {fileCount > 0 && <div className="max-h-[150px] space-y-1 overflow-auto break-words rounded-md border border-border p-3 font-mono text-[11px]">
        <p>{t('skill.preparingUpload')}</p>
        <p role={uploading ? 'status' : undefined}>{t('skill.uploadingFiles', { count: fileCount })}</p>
        {failure && <p role="alert" className="text-error">{errorMessage(failure.error)}</p>}
      </div>}
    </section>
  );
}

export function SkillEnterpriseSyncReport({ report }: { report: EnterpriseSyncResult }) {
  const { t, localeTag } = useI18n();
  const failed = report.results.filter(item => !item.success);
  return <div className="space-y-1 rounded-md border border-border bg-card p-3 text-xs text-foreground-secondary">
    <div role="status" className="space-y-1">
      <p className="font-semibold text-foreground">{t('skill.syncResult')}</p>
      <p>{t('skill.totalSkillsCount')} · {report.totalSkills.toLocaleString(localeTag)}</p>
      <p className="text-success">{t('skill.successCount')} · {report.successCount.toLocaleString(localeTag)}</p>
      <p className="text-error">{t('skill.failedCount')} · {report.failedCount.toLocaleString(localeTag)}</p>
    </div>
    {!!failed.length && <details>
      <summary className="cursor-pointer text-primary">{t('skills.skillLibraryActions.syncFailureDetails')}</summary>
      <ul className="mt-1 list-inside list-disc space-y-1 break-words">
        {failed.map(item => <li className="text-error" key={item.skillName}>
          {item.skillName}{item.version === undefined ? '' : ' · v' + item.version}
          {item.error && <span className="ml-2">{t('web.errors.request.details', {
            message: item.error.message, code: item.error.code, errorId: item.error.error_id, requestId: item.error.request_id,
          })}</span>}
        </li>)}
      </ul>
    </details>}
  </div>;
}

export function SkillEnterpriseSync({ projectId, onSynchronized }: { projectId: string; onSynchronized: (report: EnterpriseSyncResult) => void }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<EnterpriseSyncStatus>();
  const [failure, setFailure] = useState<{ error: unknown }>();
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    api.enterpriseSyncStatus(projectId, controller.signal).then(
      value => { if (!controller.signal.aborted) setStatus(value); },
      error => { if (!controller.signal.aborted) setFailure({ error }); },
    );
    return () => controller.abort();
  }, [projectId, refresh]);

  async function synchronize() {
    if (!status?.enabled || status.isSyncing || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFailure(undefined);
    try {
      const report = await api.syncEnterprise(projectId, controller.signal);
      if (!controller.signal.aborted) onSynchronized(report);
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error });
    } finally {
      request.current = null;
      if (!controller.signal.aborted) {
        setPending(false);
        setRefresh(value => value + 1);
      }
    }
  }

  const syncing = pending || Boolean(status?.isSyncing);
  return <section className="space-y-3 text-sm">
    <Button type="button" size="lg" className="w-full" disabled={!status?.enabled || syncing} onClick={() => void synchronize()}>
      <RefreshCw className={cn('size-4', syncing && 'animate-spin')} aria-hidden />
      {t(syncing ? 'skill.syncing' : 'skill.syncStart')}
    </Button>
    <p className="-mt-2 text-center text-[11px] text-foreground-muted">{t('skills.skillLibraryActions.enterpriseSyncHelp')}</p>
    {syncing && <p role="status" className="text-xs text-foreground-secondary">{t('skill.syncingProgress')}</p>}
    {!pending && (!status?.enabled || status.isSyncing) &&
      <Button type="button" size="sm" variant="outline" onClick={() => {
        setFailure(undefined);
        setRefresh(value => value + 1);
      }}>{t('skills.skillLibraryActions.refreshSyncStatus')}</Button>}
    {failure && <p role="alert" className="break-words text-error">{errorMessage(failure.error)}</p>}
    {status?.lastResult && <SkillEnterpriseSyncReport report={status.lastResult} />}
  </section>;
}

export function SkillDeleteDialog({ name, busy, failure, close, confirm }: {
  name: string;
  busy: boolean;
  failure: unknown;
  close: () => void;
  confirm: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} aria-labelledby={title} aria-describedby={description} onClose={close}
    onCancel={event => { if (busy) event.preventDefault(); }}
    onClick={event => { if (!busy && event.target === event.currentTarget) dialog.current?.close(); }}
    className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/30">
    <section className="space-y-4 p-5">
      <h2 id={title} className="font-semibold">{t('skills.skillLibrary.deleteSkillTitle')}</h2>
      <p id={description} className="break-words text-sm text-foreground-muted">
        {t('skills.skillLibraryActions.deleteSkillAndAllItsVersions', { name })}
      </p>
      {failure !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure)}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} autoFocus onClick={() => dialog.current?.close()}>{t('common.cancel')}</Button>
        <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={confirm}>
          {t(busy ? 'skills.skillLibraryActions.processing' : 'skills.skillLibraryActions.confirmDeleteSkill')}
        </Button>
      </div>
    </section>
  </dialog>;
}

export function SkillVersionActions({ projectId, skill, version, content, view, onChanged, onVersionCreated, onVersionRemoved, onSkillRemoved }: {
  projectId: string;
  skill: OptimizationSkill;
  version: number;
  content: string;
  view?: 'files' | 'versions';
  onChanged: () => void;
  onVersionCreated: (version: number) => void;
  onVersionRemoved: () => void;
  onSkillRemoved: () => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [editedContent, setEditedContent] = useState(content);
  const summary = skill.versions.find(item => item.version === version);
  const verification = summary?.externalVerification;
  const optimization = optimizationVerificationLabel(summary);
  const canActivate = !verification || verification.status === 'passed';
  const [changeLog, setChangeLog] = useState('');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function perform(operation: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFailure(undefined);
    try {
      await operation(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  async function download(signal: AbortSignal) {
    await downloadSkillZip(projectId, skill.name, version, signal);
  }

  return (
    <div className={view === 'files' ? 'shrink-0 space-y-2' : 'space-y-3 rounded-md border border-border p-3'}>
      {view !== 'files' && (verification || optimization) && <p role="status" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {optimization && <span className="text-success">{t('optimization.experiments.verificationBadge', { status:t(optimization) })}</span>}
        {verification && <span>{t(verificationStatusLabel[verification.status])}</span>}
      </p>}
      <div className="flex flex-wrap gap-2">
        {view !== 'versions' && <Button size="sm" variant="outline" disabled={pending} onClick={() => void perform(download)}>{t('skills.skillLibraryActions.downloadZip')}</Button>}
        {view !== 'files' && skill.canManage && <>
          {view !== 'versions' && <Button size="sm" variant="outline" disabled={pending || skill.activeVersion === version || !canActivate} onClick={() => void perform(async signal => {
            await api.activate(projectId, skill.name, version, signal);
            if (!signal.aborted) onChanged();
          })}>{t('skills.skillLibraryActions.activateThisVersion')}</Button>}
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setEditing(value => !value)}>{t('skills.skillLibraryActions.editAsANewVersion')}</Button>
          {typeof skill.isUploaded === 'boolean' && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => void perform(async signal => {
              await api.toggle(projectId, skill.name, !skill.isUploaded, signal);
              if (!signal.aborted) onChanged();
            })}>{skill.isUploaded ? t('skills.skillLibraryActions.clearEnabledMarker') : t('skills.skillLibraryActions.markAsEnabled')}</Button>
          )}
          {view !== 'versions' && skill.activeVersion !== version && <Button size="sm" variant="outline" disabled={pending} onClick={() => {
            if (!window.confirm(t('skills.skillLibraryActions.deleteV', { name: skill.name, version }))) return;
            void perform(async signal => {
              await api.deleteVersion(projectId, skill.name, version, signal);
              if (!signal.aborted) onVersionRemoved();
            });
          }}>{t('skills.skillLibraryActions.deleteThisVersion')}</Button>}
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => {
            setFailure(undefined);
            setConfirmDelete(true);
          }}>{t('skills.skillLibraryActions.deleteSkill')}</Button>
        </>}
      </div>
      {view !== 'files' && skill.canManage && <SkillDirectoryUpload label={t('skills.skillLibraryActions.uploadNewVersionFolder')} disabled={pending} submit={files => void perform(async signal => {
        const saved = await api.upload(projectId, files, skill.name, signal);
        if (!signal.aborted) onVersionCreated(saved.version);
      })} />}
      {view !== 'files' && editing && skill.canManage && (
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          if (!editedContent.trim()) return;
          void perform(async signal => {
            const saved = await api.createVersion(projectId, skill.name, editedContent, changeLog.trim(), signal);
            if (!signal.aborted) onVersionCreated(saved.version);
          });
        }}>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('skills.skillLibraryActions.skillMdContents')}</span>
            <textarea rows={8} required disabled={pending} value={editedContent} onChange={event => setEditedContent(event.target.value)}
              className="w-full rounded-md border border-input bg-background p-2 font-mono text-sm" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('skills.skillLibraryActions.changeDescription')}</span>
            <Input disabled={pending} value={changeLog} onChange={event => setChangeLog(event.target.value)} />
          </label>
          <Button size="sm" type="submit" disabled={pending || !editedContent.trim()}>{t('skills.skillLibraryActions.saveNewVersion')}</Button>
        </form>
      )}
      {confirmDelete && <SkillDeleteDialog name={skill.name} busy={pending} failure={failure?.error}
        close={() => { setConfirmDelete(false); setFailure(undefined); }}
        confirm={() => void perform(async signal => {
          await api.deleteSkill(projectId, skill.name, signal);
          if (!signal.aborted) {
            setConfirmDelete(false);
            onSkillRemoved();
          }
        })} />}
      {pending && !confirmDelete && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibraryActions.processing')}</p>}
      {failure && !confirmDelete && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    </div>
  );
}

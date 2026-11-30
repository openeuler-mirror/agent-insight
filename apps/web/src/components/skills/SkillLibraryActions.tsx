'use client';

import { useI18n } from '@/i18n/provider';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api/observation';
import { verificationStatusLabel, type OptimizationSkill } from '@/lib/api/optimization';
import { createSkillLibraryClient, type EnterpriseSyncResult, type EnterpriseSyncStatus, type SkillDirectoryFile } from '@/lib/api/skill-library';

const api = createSkillLibraryClient();

export function SkillDirectoryUpload({ label, submit, disabled }: {
  label: string;
  submit: (files: readonly SkillDirectoryFile[]) => void;
  disabled: boolean;
}) {
  const inputId = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-sm font-medium" htmlFor={inputId}>{label}</label>
      <Input id={inputId} type="file" multiple webkitdirectory="" className="max-w-xs" disabled={disabled}
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [], file => ({ file, path: file.webkitRelativePath }));
          event.currentTarget.value = '';
          if (files.length) submit(files);
        }} />
    </div>
  );
}

export function SkillImport({ projectId, onUploaded }: { projectId: string; onUploaded: (name: string, version: number) => void }) {
  const { t } = useI18n();
  const [uploading, setUploading] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function upload(files: readonly SkillDirectoryFile[]) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setUploading(true);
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
    <section className="space-y-2 rounded-md border border-border p-3">
      <SkillDirectoryUpload label={t('skills.skillLibraryActions.uploadSkillFolder')} submit={files => void upload(files)} disabled={uploading} />
      {uploading && <p role="status" className="text-sm text-foreground-muted">{t('skills.skillLibraryActions.uploadingSkill')}</p>}
      {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    </section>
  );
}

export function SkillEnterpriseSync({ projectId, onSynchronized }: { projectId: string; onSynchronized: () => void }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<EnterpriseSyncStatus>();
  const [result, setResult] = useState<EnterpriseSyncResult>();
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
      if (!controller.signal.aborted) {
        setResult(report);
        onSynchronized();
      }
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

  if (!status?.enabled && !failure) return null;
  const report = result ?? status?.lastResult;
  return <section className="space-y-2 rounded-md border border-border p-3 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      {status?.enabled && <Button size="sm" variant="outline" disabled={pending || status.isSyncing} onClick={() => void synchronize()}>
        {pending || status.isSyncing ? t('skills.skillLibraryActions.syncingEnterpriseSkills') : t('skills.skillLibraryActions.syncEnterpriseSkills')}
      </Button>}
      <Button size="sm" variant="outline" disabled={pending} onClick={() => {
        setFailure(undefined);
        setRefresh(value => value + 1);
      }}>{t('skills.skillLibraryActions.refreshSyncStatus')}</Button>
    </div>
    {failure && <p role="alert" className="break-words text-error">{errorMessage(failure.error)}</p>}
    {report && <>
      <p role="status">{t('skills.skillLibraryActions.total') + ' '}{report.totalSkills}{' ' + t('skills.skillLibraryActions.succeeded') + ' '}{report.successCount}{' ' + t('skills.skillLibraryActions.failed') + ' '}{report.failedCount}</p>
      {!!report.results.length && <ul className="space-y-1">{report.results.map(item => <li key={item.skillName}>
        {item.skillName} · {item.success ? (item.version === undefined ? t('skills.skillLibraryActions.synced') : `v${item.version}`) : t('skills.skillLibraryActions.notSynced')}
        {item.error && <span className="ml-2 break-words text-error">
          {item.error.message} · {item.error.code}{' ' + t('optimization.skillCandidateRecords.errorId') + ' '}{item.error.error_id}{' ' + t('optimization.skillCandidateRecords.requestId') + ' '}{item.error.request_id}
        </span>}
      </li>)}</ul>}
    </>}
  </section>;
}

export function SkillVersionActions({ projectId, skill, version, content, onChanged, onVersionCreated, onVersionRemoved, onSkillRemoved }: {
  projectId: string;
  skill: OptimizationSkill;
  version: number;
  content: string;
  onChanged: () => void;
  onVersionCreated: (version: number) => void;
  onVersionRemoved: () => void;
  onSkillRemoved: () => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [editedContent, setEditedContent] = useState(content);
  const verification = skill.versions.find(item => item.version === version)?.externalVerification;
  const canActivate = !verification || verification.status === 'passed';
  const [changeLog, setChangeLog] = useState('');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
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
    const archive = await api.download(projectId, skill.name, version, signal);
    if (signal.aborted) return;
    const url = URL.createObjectURL(archive);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${skill.name.replace(/[^\p{L}\p{N}._-]/gu, '_')}-v${version}.zip`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      {verification && <p role="status" className="text-sm">{t(verificationStatusLabel[verification.status])}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void perform(download)}>{t('skills.skillLibraryActions.downloadZip')}</Button>
        {skill.canManage && <>
          <Button size="sm" variant="outline" disabled={pending || skill.activeVersion === version || !canActivate} onClick={() => void perform(async signal => {
            await api.activate(projectId, skill.name, version, signal);
            if (!signal.aborted) onChanged();
          })}>{t('skills.skillLibraryActions.activateThisVersion')}</Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setEditing(value => !value)}>{t('skills.skillLibraryActions.editAsANewVersion')}</Button>
          {typeof skill.isUploaded === 'boolean' && (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => void perform(async signal => {
              await api.toggle(projectId, skill.name, !skill.isUploaded, signal);
              if (!signal.aborted) onChanged();
            })}>{skill.isUploaded ? t('skills.skillLibraryActions.clearEnabledMarker') : t('skills.skillLibraryActions.markAsEnabled')}</Button>
          )}
          <Button size="sm" variant="outline" disabled={pending} onClick={() => {
            if (!window.confirm(t('skills.skillLibraryActions.deleteV', { name: skill.name, version }))) return;
            void perform(async signal => {
              await api.deleteVersion(projectId, skill.name, version, signal);
              if (!signal.aborted) onVersionRemoved();
            });
          }}>{t('skills.skillLibraryActions.deleteThisVersion')}</Button>
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => {
            if (!window.confirm(t('skills.skillLibraryActions.deleteSkillAndAllItsVersions', { name: skill.name }))) return;
            void perform(async signal => {
              await api.deleteSkill(projectId, skill.name, signal);
              if (!signal.aborted) onSkillRemoved();
            });
          }}>{t('skills.skillLibraryActions.deleteSkill')}</Button>
        </>}
      </div>
      {skill.canManage && <SkillDirectoryUpload label={t('skills.skillLibraryActions.uploadNewVersionFolder')} disabled={pending} submit={files => void perform(async signal => {
        const saved = await api.upload(projectId, files, skill.name, signal);
        if (!signal.aborted) onVersionCreated(saved.version);
      })} />}
      {editing && skill.canManage && (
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
      {pending && <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillOptimizationSessions.processing')}</p>}
      {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    </div>
  );
}

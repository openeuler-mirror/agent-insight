'use client';

import Link from 'next/link';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import { errorMessage } from '@/lib/shared/errors/api-request';
import type { OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { cn } from '@/lib/shared/utils';
import { SkillDeleteDialog } from './SkillLibraryActions';

const api = createSkillLibraryClient();

export function skillUrl(name: string, version?: number) {
  const query = new URLSearchParams({ name });
  if (version !== undefined) query.set('version', String(version));
  return '/skill-detail?' + query;
}

export function SkillCatalogCard({ projectId, skill, onChanged, onOpen }: {
  projectId: string;
  skill: OptimizationSkill;
  onChanged: () => void;
  onOpen: (version?: number, tab?: 'overview' | 'versions') => void;
}) {
  const { t, localeTag } = useI18n();
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController>(null);
  const [pending, setPending] = useState<'upload' | 'delete'>();
  const [error, setError] = useState<{ cause: unknown }>();
  const [uploaded, setUploaded] = useState<number>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const versions = skill.versions.slice().sort((a, b) => b.version - a.version);

  useEffect(() => () => active.current?.abort(), []);

  async function perform(kind: 'upload' | 'delete', execute: (signal: AbortSignal) => Promise<void>) {
    if (active.current || !skill.canManage) return;
    const request = new AbortController();
    active.current = request;
    setPending(kind);
    setError(undefined);
    setUploaded(undefined);
    try {
      await execute(request.signal);
      if (!request.signal.aborted) onChanged();
    } catch (cause) {
      if (!request.signal.aborted) setError({ cause });
    } finally {
      active.current = null;
      if (!request.signal.aborted) setPending(undefined);
    }
  }

  return <article className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm hover:border-foreground-muted">
    <Link href={skillUrl(skill.name, skill.activeVersion)} prefetch={false} className="block grow px-5 pt-4 pb-3 hover:bg-background-secondary"
      onNavigate={event => { event.preventDefault(); onOpen(skill.activeVersion); }}>
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="grow break-all font-mono text-[15px] font-semibold tracking-tight">{skill.name}</h3>
        {skill.category && <span className="rounded bg-background-secondary px-2 py-0.5 text-[10px] text-foreground-muted">{skill.category}</span>}
      </header>
      <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px] text-foreground-muted">
        <span>{versions.length} {t('skills.skillLibrary.versions')}</span>
        {skill.updatedAt && !Number.isNaN(Date.parse(skill.updatedAt)) && <time dateTime={skill.updatedAt}>· {t('optimization.skillGeneratorFiles.updated')} {new Date(skill.updatedAt).toLocaleDateString(localeTag)}</time>}
      </div>
      <p className="line-clamp-2 text-[13px] leading-relaxed text-foreground-secondary">{skill.description || t('skill.catalog.noDescription')}</p>
    </Link>
    <div className="flex flex-wrap items-center gap-2 px-5 pt-2 pb-2.5">
      <span className="text-[10px] uppercase tracking-wide text-foreground-muted">{t('optimization.parity.jumpToVersion')}</span>
      <nav aria-label={skill.name + ' ' + t('optimization.parity.jumpToVersion')} className="flex min-w-0 flex-1 items-center gap-1 overflow-auto">
        {versions.slice(0, 4).map(item => <Link key={item.version} href={skillUrl(skill.name, item.version)} prefetch={false}
          title={'v' + item.version + (item.createdAt && !Number.isNaN(Date.parse(item.createdAt)) ? ' · ' + new Date(item.createdAt).toLocaleDateString(localeTag) : '')}
          onNavigate={event => { event.preventDefault(); onOpen(item.version); }}
          className={cn('inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[10px] font-semibold hover:bg-background-secondary',
            item.version === skill.activeVersion ? 'bg-success-subtle text-success' : 'text-foreground-secondary')}>
          v{item.version}
          {item.version === skill.activeVersion && <>
            <span aria-hidden className="size-1 rounded-full bg-success" />
            <span className="sr-only">{t('skills.skillLibrary.currentVersion')}</span>
          </>}
        </Link>)}
        {versions.length > 4 && <span className="self-center text-[10px] text-foreground-muted">+{versions.length - 4}</span>}
      </nav>
      <Link href={skillUrl(skill.name) + '#skill-versions'} prefetch={false}
        onNavigate={event => { event.preventDefault(); onOpen(undefined, 'versions'); }}
        className="shrink-0 text-[10px] font-medium text-foreground-secondary hover:text-primary">
        {t('optimization.parity.versionHistory')} →
      </Link>
      {skill.canManage && <>
        <Button type="button" size="sm" variant="outline" className="h-[22px] gap-1 px-2 text-[11px] text-primary"
          title={t('skills.skillLibraryActions.uploadNewVersionFolder')} disabled={!!pending} onClick={() => picker.current?.click()}>
          <Plus className="size-3" aria-hidden />{pending === 'upload' ? t('skills.skillLibraryActions.uploadingSkill') : t('optimization.parity.newVersion')}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={!!pending}
          title={t('skills.skillLibraryActions.deleteSkill')} className="h-[22px] gap-1 px-2 text-[11px] text-error hover:bg-error-subtle hover:text-error" onClick={() => {
            setError(undefined);
            setConfirmDelete(true);
          }}><Trash2 className="size-3" aria-hidden />{t('common.delete')}</Button>
        <input ref={picker} type="file" webkitdirectory="" multiple hidden
          aria-label={skill.name + ' ' + t('skills.skillLibraryActions.uploadNewVersionFolder')}
          onChange={event => {
            const files = Array.from(event.currentTarget.files ?? [], file => ({ file, path: file.webkitRelativePath }));
            event.currentTarget.value = '';
            if (!files.length) return;
            const folder = files[0].path.split('/')[0];
            if (folder && folder !== skill.name) {
              setUploaded(undefined);
              setError({ cause: createUiError('skills.skillLibrary.versionFolderMismatch', 'WEB_SKILL_VERSION_FOLDER_MISMATCH', { folder, name: skill.name }) });
              return;
            }
            void perform('upload', async signal => {
              const saved = await api.upload(projectId, files, skill.name, signal);
              if (!signal.aborted) setUploaded(saved.version);
            });
          }} />
      </>}
    </div>
    {confirmDelete && <SkillDeleteDialog name={skill.name} busy={pending === 'delete'} failure={error?.cause}
      close={() => { setConfirmDelete(false); setError(undefined); }}
      confirm={() => void perform('delete', async signal => {
        await api.deleteSkill(projectId, skill.name, signal);
        if (!signal.aborted) setConfirmDelete(false);
      })} />}
    {error && !confirmDelete && <p role="alert" className="break-words px-5 pb-2 text-xs text-error">{errorMessage(error.cause)}</p>}
    {uploaded !== undefined && <p role="status" className="px-5 pb-2 text-xs"><Link className="text-primary hover:underline"
      href={skillUrl(skill.name, uploaded)} prefetch={false} onNavigate={event => { event.preventDefault(); onOpen(uploaded, 'versions'); }}>
      {t('optimization.parity.newVersion')} · v{uploaded}
    </Link></p>}
  </article>;
}

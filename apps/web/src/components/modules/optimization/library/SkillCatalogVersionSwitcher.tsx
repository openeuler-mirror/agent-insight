'use client';

import Link from 'next/link';
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { OptimizationSkill, SkillVersionSummary } from '@/lib/api/modules/optimization/optimization';
import { cn } from '@/lib/shared/utils';
import { skillUrl } from './SkillCatalogCard';
import { canActivateCatalogVersion, formatSkillVersionDate, skillCatalogVersionLabel } from '../../../../lib/modules/optimization/skill-catalog-versions';

export function SkillCatalogVersionSwitcher({ skill, versions, selected, older, newer, busy, select, activate }: {
  skill: OptimizationSkill;
  versions: SkillVersionSummary[];
  selected: number;
  older?: number;
  newer?: number;
  busy: boolean;
  select: (version: number) => void;
  activate: (version: number) => void;
}) {
  const { t, localeTag } = useI18n();
  const more = useRef<HTMLDetailsElement>(null);
  const current = versions.find(row => row.version === selected);
  const live = versions.find(row => row.version === skill.activeVersion);
  const viewingActive = current?.version === skill.activeVersion;

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (more.current?.open && event.target instanceof Node && !more.current.contains(event.target)) more.current.open = false;
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);

  const versionLink = (row: SkillVersionSummary, menu = false) => <Link key={row.version} href={skillUrl(skill.name, row.version)}
    prefetch={false} aria-current={row.version === selected ? 'page' : undefined}
    title={formatSkillVersionDate(row.createdAt, localeTag)}
    onNavigate={event => {
      event.preventDefault();
      if (more.current) more.current.open = false;
      select(row.version);
    }} className={cn('inline-flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-semibold',
      row.version === selected ? 'bg-primary text-primary-foreground' : 'hover:bg-background-secondary',
      menu && 'w-full justify-between')}>
    <span className="inline-flex items-center gap-1.5 font-mono">
      {skillCatalogVersionLabel(row)}
      {row.version === skill.activeVersion && <span className="size-1 rounded-full bg-success" aria-hidden />}
    </span>
    {menu && <time dateTime={row.createdAt} className={cn('whitespace-nowrap text-[10px] font-normal',
      row.version !== selected && 'text-foreground-muted')}>{formatSkillVersionDate(row.createdAt, localeTag)}</time>}
  </Link>;

  return <nav aria-label={t('skills.skillLibrary.viewSkillVersions')} className={cn('flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-6 py-3 text-xs',
    viewingActive ? 'bg-success-subtle' : 'bg-background-secondary')}>
    <span className={cn('text-[10px] font-medium uppercase tracking-widest',
      viewingActive ? 'text-success' : 'text-foreground-muted')}>
      {t(viewingActive ? 'skills.skillLibrary.viewingActiveVersion' : 'skills.skillLibrary.viewingHistoricalVersion')}
    </span>
    <div className="flex gap-0.5">
      <Button type="button" size="icon" variant="outline" className="size-7" aria-label={t('skills.skillLibrary.previousVersion')}
        title={t('skills.skillLibrary.previousVersion')} aria-keyshortcuts="[" disabled={older === undefined}
        onClick={() => { if (older !== undefined) select(older); }}><ChevronLeft size={14} aria-hidden /></Button>
      <Button type="button" size="icon" variant="outline" className="size-7" aria-label={t('skills.skillLibrary.nextVersion')}
        title={t('skills.skillLibrary.nextVersion')} aria-keyshortcuts="]" disabled={newer === undefined}
        onClick={() => { if (newer !== undefined) select(newer); }}><ChevronRight size={14} aria-hidden /></Button>
    </div>
    <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-card p-0.5">
      {versions.slice(0, 4).map(row => versionLink(row))}
      {versions.length > 4 && <details ref={more} className="relative">
        <summary className="flex cursor-pointer list-none items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] text-foreground-secondary hover:bg-background-secondary">
          {t('skills.skillLibrary.moreVersions')}<ChevronDown className="size-3" aria-hidden />
        </summary>
        <div className="absolute right-0 z-10 mt-1 max-h-52 w-52 max-w-[calc(100vw-3rem)] overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-lg">
          {versions.slice(4).map(row => versionLink(row, true))}
        </div>
      </details>}
    </div>
    {current && <div className="flex items-center gap-2 text-[11px] text-foreground-muted">
      <time className="font-mono" dateTime={current.createdAt}>{formatSkillVersionDate(current.createdAt, localeTag)}</time>
      <span aria-hidden="true">·</span><span title={t('skills.skillLibrary.versionAuthorUnavailable')}>—</span>
    </div>}
    <div className="ml-auto flex items-center gap-2">
      {viewingActive ? <span role="status" className="inline-flex items-center gap-1.5 rounded-md border border-success-border bg-card px-2.5 py-1 text-[11px] font-medium text-success">
        <Check className="size-3" aria-hidden />{t('skills.skillLibrary.currentlyActive')}
      </span> : <>
        <span className="text-[11px] text-foreground-muted">{t('skills.skillLibrary.activeVersionLabel')}{' · '}
          <span className="font-mono font-semibold">{live ? skillCatalogVersionLabel(live) : '—'}</span>
        </span>
        {current && skill.canManage && <Button type="button" size="sm" disabled={busy || !canActivateCatalogVersion(skill, selected)}
          onClick={() => activate(selected)}>{t('skills.skillLibraryActions.activateThisVersion')}</Button>}
      </>}
    </div>
  </nav>;
}

'use client';

import { ChevronLeft, ChevronRight, FolderSearch, Search, X } from 'lucide-react';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import type { SkillLibraryFilters } from '@/lib/api/optimization';
import { useI18n } from '@/i18n/provider';

const library = createSkillLibraryClient();
const pageSize = 9;

export function WorkbenchAssetPicker({ projectId, disabled, onChoose }: {
  projectId: string;
  disabled: boolean;
  onChoose: (skill: { name: string; version: number }) => void;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [source, setSource] = useState<NonNullable<SkillLibraryFilters['source']>>('all');
  const [page, setPage] = useState(1);
  const [versions, setVersions] = useState<Record<string, number>>({});
  const read = useCallback((signal: AbortSignal) => library.listSkills(projectId, signal, undefined,
    { search, category, source, page, pageSize }), [projectId, search, category, source, page]);
  const result = useInsightRead(read, open);
  const data = result?.data;
  const total = data?.total;
  const range = total ? `${((data?.page ?? page) - 1) * pageSize + 1}–${Math.min((data?.page ?? page) * pageSize, total)} / ${total.toLocaleString(localeTag)}`
    : t('dashboard.table.totalRecords', { count: data?.items.length ?? 0 });

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSearch(String(form.get('skillSearch') ?? '').trim());
    setCategory(String(form.get('skillCategory') ?? '').trim());
    setSource((form.get('skillSource') ?? 'all') as typeof source);
    setPage(1);
  }

  return <>
    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => {
      setOpen(true);
      dialog.current?.showModal();
    }}><FolderSearch size={14} />{t('skillWorkbench.copilot.pickAsset')}</Button>

    <dialog ref={dialog} onClose={() => setOpen(false)} aria-labelledby="workbench-asset-title"
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      className="m-auto max-h-[86dvh] w-[calc(100%-2rem)] max-w-6xl overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/30">
      <div className="flex max-h-[86dvh] flex-col">
        <header className="flex items-center gap-3 border-b border-border px-5 py-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary">
            <FolderSearch className="size-4.5" aria-hidden />
          </span>
          <div>
            <h2 className="text-sm font-semibold" id="workbench-asset-title">{t('optimization.parity.assetPickerTitle')}</h2>
            <p className="mt-0.5 text-xs text-foreground-muted">{t('optimization.parity.assetPickerBrowseHelp')}</p>
          </div>
          <button type="button" onClick={() => dialog.current?.close()}
            className="ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-md text-foreground-muted hover:bg-background-secondary"
            aria-label={t('common.close')}><X className="size-4" aria-hidden /></button>
        </header>

        <div className="border-b border-border bg-background-secondary px-5 py-3">
          <form className="flex flex-col gap-3 lg:flex-row lg:items-center" onSubmit={apply}>
            <div className="flex min-w-0 flex-1 items-center gap-2 lg:min-w-[28rem]">
              <label className="flex h-10 min-w-0 flex-1 items-center rounded-md border border-border bg-card px-3 focus-within:border-primary">
                <Search className="mr-2 size-4 shrink-0 text-foreground-muted" aria-hidden />
                <input name="skillSearch" defaultValue={search} maxLength={100} placeholder={t('skills.skillLibrary.nameOrDescription')}
                  aria-label={t('skills.skillLibrary.nameOrDescription')} className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-foreground-muted" />
              </label>
              <Button type="submit" size="sm" className="h-10 shrink-0">{t('skills.skillLibrary.findSkills')}</Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
              <input name="skillCategory" defaultValue={category} maxLength={100} placeholder={t('optimization.parity.allCategories')}
                aria-label={t('optimization.parity.allCategories')} className="h-10 min-w-40 flex-1 rounded-md border border-border bg-card px-3 text-sm outline-none placeholder:text-foreground-muted focus:border-primary lg:w-40 lg:flex-none" />
              <select name="skillSource" defaultValue={source} aria-label={t('quality.problems.source')}
                className="h-10 min-w-32 rounded-md border border-border bg-card px-3 text-sm outline-none focus:border-primary">
                <option value="all">{t('common.all')}</option>
                <option value="generated">{t('skills.skillLibrary.generatedByPlatform')}</option>
                <option value="uploaded">{t('skills.skillLibrary.uploaded')}</option>
              </select>
            </div>
          </form>
        </div>

        <div className="min-h-48 flex-1 overflow-y-auto p-5 lg:min-h-[430px]">
          <InsightReadState state={result} loading={t('skills.skillLibrary.loadingSkills')} />
          {data?.items.length ? <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.items.map(skill => {
              const saved = versions[skill.name];
              const version = skill.versions.find(item => item.version === saved)?.version ??
                skill.versions.find(item => item.version === skill.activeVersion)?.version ?? skill.versions[0]?.version;
              return <article key={skill.name} className="flex min-h-48 flex-col rounded-lg border border-border bg-card p-4 hover:border-primary">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-sm font-semibold">{skill.name}</h3>
                    <p className="mt-0.5 text-[11px] text-foreground-muted">{skill.category && skill.category + ' · '}
                      {t(skill.isUploaded ? 'skills.skillLibrary.uploaded' : 'skills.skillLibrary.generatedByPlatform')}
                    </p>
                  </div>
                  {skill.visibility && <span className="rounded bg-background-secondary px-1.5 py-0.5 text-[10px] text-foreground-muted">{skill.visibility}</span>}
                </div>
                <p className="mt-3 line-clamp-2 text-xs leading-5 text-foreground-secondary">{skill.description || t('skill.catalog.noDescription')}</p>
                <div className="mt-2 flex min-h-5 flex-wrap gap-1">
                  {skill.tags?.slice(0, 3).map(tag => <span key={tag} className="rounded bg-background-secondary px-1.5 py-0.5 text-[10px] text-foreground-muted">{tag}</span>)}
                </div>
                <div className="mt-auto flex items-center gap-2 pt-3">
                  <select aria-label={skill.name + ' ' + t('common.version')} value={version ?? ''} disabled={version === undefined || disabled}
                    onChange={event => setVersions(previous => ({ ...previous, [skill.name]: Number(event.target.value) }))}
                    className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary disabled:opacity-50">
                    {skill.versions.map(item => <option key={item.version} value={item.version}>v{item.version}
                      {item.version === skill.activeVersion ? ' (' + t('platform.modelConfiguration.current') + ')' : ''}
                    </option>)}
                  </select>
                  <Button type="button" size="sm" disabled={disabled || version === undefined} onClick={() => {
                    if (version === undefined) return;
                    onChoose({ name: skill.name, version });
                    dialog.current?.close();
                  }}>{t('skillWorkbench.copilot.browseVersion')}</Button>
                </div>
              </article>;
            })}
          </div> : data && <div className="flex h-80 flex-col items-center justify-center text-center">
            <FolderSearch className="size-6 text-foreground-muted" aria-hidden />
            <p className="mt-3 text-sm font-medium">{t('skills.skillLibrary.noMatchingSkills')}</p>
            <p className="mt-1 text-xs text-foreground-muted">{t('optimization.parity.adjustAssetFilters')}</p>
          </div>}
        </div>

        <footer className="flex items-center border-t border-border px-5 py-3 text-xs text-foreground-muted">
          <span>{range}</span><span className="flex-1" />
          <Button type="button" size="icon" variant="outline" aria-label={t('dashboard.table.previous')} disabled={!data || page <= 1}
            className="size-8" onClick={() => setPage(current => Math.max(1, current - 1))}><ChevronLeft className="size-4" aria-hidden /></Button>
          <span className="mx-3">{data?.page ?? page}{data?.pages !== undefined && ' / ' + data.pages}</span>
          <Button type="button" size="icon" variant="outline" aria-label={t('dashboard.table.next')}
            disabled={!data || (data.pages !== undefined ? page >= data.pages : !data.nextCursor)}
            className="size-8" onClick={() => setPage(current => current + 1)}><ChevronRight className="size-4" aria-hidden /></Button>
        </footer>
      </div>
    </dialog>
  </>;
}

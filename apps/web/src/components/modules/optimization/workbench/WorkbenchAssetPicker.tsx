'use client';

import { ChevronLeft, ChevronRight, FolderSearch, Loader2, Search, X } from 'lucide-react';
import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import type { SkillLibraryFilters } from '@/lib/api/modules/optimization/optimization';
import { useI18n } from '@/i18n/provider';

const library = createSkillLibraryClient();
const pageSize = 9;

export function WorkbenchAssetPicker({ projectId, disabled, onChoose, selectionError, purpose = 'browse', renderTrigger }: {
  projectId: string;
  disabled: boolean;
  onChoose: (skill: { name: string; version: number }, onChosen: () => void) => void;
  selectionError?: { error: unknown };
  purpose?: 'bind' | 'browse';
  renderTrigger?: (open: () => void) => ReactNode;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [source, setSource] = useState<NonNullable<SkillLibraryFilters['source']>>('all');
  const [page, setPage] = useState(1);
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [attempted, setAttempted] = useState(false);
  const [searchRevision, repeatSearch] = useState(0);
  const read = useCallback((signal: AbortSignal) => {
    return library.listSkills(projectId, signal, undefined, { search, category: category.trim(), source, page, pageSize });
  }, [projectId, search, category, source, page, searchRevision]);
  const result = useInsightRead(read, open, projectId);
  const data = result?.data;
  const loading = !result || result.retained;
  const selecting = attempted && disabled;
  const total = data?.total;
  const shownPage = data?.page ?? page;
  const range = total
    ? `${((shownPage - 1) * pageSize + 1).toLocaleString(localeTag)}–${Math.min(shownPage * pageSize, total).toLocaleString(localeTag)} / ${total.toLocaleString(localeTag)}`
    : t('skillWorkbench.copilot.assetPickerEmptyCount');

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSearch(String(form.get('skillSearch') ?? '').trim());
    setPage(1);
    repeatSearch(value => value + 1);
  }

  function openPicker() {
    setAttempted(false);
    setOpen(true);
    dialog.current?.showModal();
  }

  return <>
    {renderTrigger ? renderTrigger(openPicker) :
      <button type="button" disabled={disabled} onClick={openPicker}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 text-[11px] text-foreground-secondary hover:bg-background-secondary disabled:opacity-50">
        <FolderSearch className="size-3.5" aria-hidden />{t('skillWorkbench.copilot.pickAsset')}
      </button>}

    <dialog ref={dialog} onClose={() => setOpen(false)} aria-labelledby={titleId}
      onCancel={event => { if (selecting) event.preventDefault(); }}
      onClick={event => { if (!selecting && event.target === event.currentTarget) dialog.current?.close(); }}
      className="m-auto max-h-[86dvh] w-[calc(100%-2rem)] max-w-6xl overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/30">
      <div className="flex max-h-[86dvh] flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary">
            <FolderSearch className="size-4.5" aria-hidden />
          </span>
          <div>
            <h2 className="text-sm font-semibold" id={titleId}>{t('optimization.parity.assetPickerTitle')}</h2>
            <p className="mt-0.5 text-xs text-foreground-muted">{t(purpose === 'bind' ? 'skillWorkbench.copilot.assetPickerBindHelp' : 'skillWorkbench.copilot.assetPickerBrowseHelp')}</p>
          </div>
          <button type="button" disabled={selecting} onClick={() => dialog.current?.close()}
            className="ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-md text-foreground-muted hover:bg-background-secondary disabled:opacity-50"
            aria-label={t('common.close')}><X className="size-4" aria-hidden /></button>
        </header>

        <div className="shrink-0 border-b border-border bg-background-secondary px-5 py-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <form className="flex min-w-0 flex-1 items-center gap-2 lg:min-w-[28rem]" onSubmit={apply}>
              <label className="flex h-10 min-w-0 flex-1 items-center rounded-md border border-border bg-card px-3 focus-within:border-primary">
                <Search className="mr-2 size-4 shrink-0 text-foreground-muted" aria-hidden />
                <input name="skillSearch" defaultValue={search} maxLength={100} disabled={selecting}
                  placeholder={t('skillWorkbench.copilot.assetPickerSearchPlaceholder')} aria-label={t('skillWorkbench.copilot.assetPickerSearchPlaceholder')}
                  className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-foreground-muted" />
              </label>
              <Button type="submit" size="sm" className="h-10 shrink-0 px-4" disabled={selecting}>{t('skillWorkbench.copilot.assetPickerSearch')}</Button>
            </form>
            <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
              <input name="skillCategory" value={category} maxLength={100} disabled={selecting} placeholder={t('optimization.parity.allCategories')}
                aria-label={t('optimization.parity.allCategories')} onChange={event => { setCategory(event.target.value); setPage(1); }}
                className="h-10 min-w-40 flex-1 rounded-md border border-border bg-card px-3 text-sm outline-none placeholder:text-foreground-muted focus:border-primary lg:w-40 lg:flex-none" />
              <select name="skillSource" value={source} disabled={selecting} aria-label={t('quality.problems.source')}
                onChange={event => { setSource(event.target.value as typeof source); setPage(1); }}
                className="h-10 min-w-32 rounded-md border border-border bg-card px-3 text-sm outline-none focus:border-primary">
                <option value="all">{t('skillWorkbench.copilot.assetPickerAllSources')}</option>
                <option value="generated">{t('skills.skillLibrary.generatedByPlatform')}</option>
                <option value="uploaded">{t('skillWorkbench.copilot.assetPickerUploaded')}</option>
              </select>
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 lg:h-[430px]" aria-busy={loading || selecting}>
          {attempted && selectionError && <InsightReadState state={selectionError} loading="" />}
          {!loading && result && 'error' in result && <InsightReadState state={result} loading="" />}
          {loading && !data && <div role="status" className="flex h-80 items-center justify-center gap-2 text-xs text-foreground-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden />{t('skills.skillLibrary.loadingSkills')}
          </div>}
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
                      {t(skill.isUploaded ? 'skillWorkbench.copilot.assetPickerUploaded' : 'skills.skillLibrary.generatedByPlatform')}
                    </p>
                  </div>
                  {skill.visibility && <span className="rounded bg-background-secondary px-1.5 py-0.5 text-[10px] text-foreground-muted">{skill.visibility}</span>}
                </div>
                <p className="mt-3 line-clamp-2 text-xs leading-5 text-foreground-secondary">{skill.description || t('skill.catalog.noDescription')}</p>
                <div className="mt-2 flex min-h-5 flex-wrap gap-1">
                  {skill.tags?.slice(0, 3).map(tag => <span key={tag} className="rounded bg-background-secondary px-1.5 py-0.5 text-[10px] text-foreground-muted">{tag}</span>)}
                </div>
                <div className="mt-auto flex items-center gap-2 pt-3">
                  <select aria-label={skill.name + ' ' + t('common.version')} value={version ?? ''} disabled={version === undefined || disabled || loading}
                    onChange={event => setVersions(previous => ({ ...previous, [skill.name]: Number(event.target.value) }))}
                    className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary disabled:opacity-50">
                    {skill.versions.map(item => <option key={item.version} value={item.version}>v{item.version}
                      {item.version === skill.activeVersion ? ' (' + t('skillWorkbench.copilot.activeVersion') + ')' : ''}
                    </option>)}
                  </select>
                  <Button type="button" size="sm" disabled={disabled || loading || version === undefined}
                    aria-label={t('skillWorkbench.copilot.assetPickerSelect')}
                    onClick={() => {
                      if (version === undefined) return;
                      setAttempted(true);
                      onChoose({ name: skill.name, version }, () => dialog.current?.close());
                    }}>
                    {selecting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : t('skillWorkbench.copilot.assetPickerSelect')}
                  </Button>
                </div>
              </article>;
            })}
          </div> : data && <div className="flex h-80 flex-col items-center justify-center text-center">
            <FolderSearch className="size-6 text-foreground-muted" aria-hidden />
            <p className="mt-3 text-sm font-medium">{t('skills.skillLibrary.noMatchingSkills')}</p>
            <p className="mt-1 text-xs text-foreground-muted">{t('optimization.parity.adjustAssetFilters')}</p>
          </div>}
        </div>

        <footer className="flex shrink-0 items-center border-t border-border px-5 py-3 text-xs text-foreground-muted">
          <span>{range}</span><span className="flex-1" />
          <Button type="button" size="icon" variant="outline" aria-label={t('dashboard.table.previous')} disabled={!data || shownPage <= 1 || loading || selecting}
            className="size-8" onClick={() => setPage(shownPage - 1)}><ChevronLeft className="size-4" aria-hidden /></Button>
          <span className="mx-3">{data?.page ?? page}{data?.pages !== undefined && ' / ' + data.pages}</span>
          <Button type="button" size="icon" variant="outline" aria-label={t('dashboard.table.next')}
            disabled={!data || loading || selecting || (data.pages !== undefined ? shownPage >= data.pages : !data.nextCursor)}
            className="size-8" onClick={() => setPage(shownPage + 1)}><ChevronRight className="size-4" aria-hidden /></Button>
        </footer>
      </div>
    </dialog>
  </>;
}

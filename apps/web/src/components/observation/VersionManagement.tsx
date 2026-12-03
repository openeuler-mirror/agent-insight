'use client';

import Link from 'next/link';
import { Loader2, Pencil, Plus, Tag, Trash2 } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { clusterTraceTagsByPrefix } from '@/lib/observation/trace-tag-clustering';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/shell/PageContainer';
import { VersionSelect } from './VersionSelect';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { createVersionManagementApi, type TagKind, type TraceTag, type TraceTagDraft } from '@/lib/api/version-management';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createVersionManagementApi();
const labels = (translate: Translate) => ({ version: translate('observation.version-management.version-tag'), business: translate('observation.version-management.business-tag') });
const colorSwatches = ['#6366f1', '#16a34a', '#0ea5e9', '#f59e0b', '#ef4444', '#8b5cf6', '#64748b'] as const;
const empty: TraceTagDraft = { name: '', description: '', kind: 'version', color: '#6366f1' };

export function VersionManagement({ projectId }: { projectId: string }) {
  const { t: translate, localeTag } = useI18n();
  const [tags, setTags] = useState<TraceTag[]>();
  const [draft, setDraft] = useState<{ id?: string; data: TraceTagDraft }>();
  const [deleteTarget, setDeleteTarget] = useState<TraceTag>();
  const editDialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [reloading, setReloading] = useState(0);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<'tag-saved' | 'tag-deleted'>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const editing = draft !== undefined;
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const dialog = editDialog.current;
    if (editing && dialog && !dialog.open) dialog.showModal();
  }, [editing]);
  useEffect(() => {
    const controller = new AbortController();
    api.tags(projectId, controller.signal).then(
      result => { if (!controller.signal.aborted) setTags(result); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    );
    return () => controller.abort();
  }, [projectId, reloading]);

  async function mutate(successNotice: 'tag-saved' | 'tag-deleted', action: (signal: AbortSignal) => Promise<unknown>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await action(controller.signal);
      if (controller.signal.aborted) return;
      setDraft(undefined);
      setDeleteTarget(undefined);
      editDialog.current?.close();
      deleteDialog.current?.close();
      setNotice(successNotice);
      setReloading(value => value + 1);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const kinds = Object.entries(labels(translate)) as [TagKind, string][];
  const count = (value: number) => value.toLocaleString(localeTag);

  function openCreate(kind: TagKind, prefix?: string | null) {
    setDraft({ data: { ...empty, name: prefix ? prefix + '_' : '', kind } });
    setError(undefined);
  }

  function openEdit(tag: TraceTag) {
    setDraft({ id: tag.id, data: { name: tag.name, kind: tag.kind,
      color: /^#[0-9a-f]{6}$/i.test(tag.color) ? tag.color : empty.color, description: tag.description ?? '' } });
    setError(undefined);
  }

  const currentTags = tags ?? [];
  const summary = [
    { label: translate('observation.version-management.total-tags'), value: currentTags.length },
    ...kinds.map(([kind, label]) => ({ label, value: currentTags.filter(tag => tag.kind === kind).length })),
    { label: translate('observation.version-management.trace-bindings'), value: currentTags.reduce((sum, tag) => sum + tag.usageCount, 0) },
  ];

  return <div className="space-y-4 text-sm">
    <PageHeader title={translate('nav.versionManagement')} description={translate('observation.version-management.subtitle')}
      actions={<Button type="button" size="sm" disabled={saving || !tags} onClick={() => openCreate('version')}>
        <Plus size={15} aria-hidden />{translate('observation.version-management.new-tag')}
      </Button>} />
    <dl className="grid gap-3 md:grid-cols-4">
      {summary.map(({ label, value }) => <div key={label} className="rounded-md border border-border bg-card px-4 py-3">
        <dt className="text-xs text-foreground-muted">{label}</dt><dd className="mt-1 text-2xl font-semibold tabular-nums">{count(value)}</dd>
      </div>)}
    </dl>
    <p className="rounded-md border border-border bg-background-secondary px-3 py-2 text-foreground-secondary">
      {translate('observation.version-management.usage-hint')}
    </p>
    {notice && <p role="status" className="text-sm text-success">{translate('observation.version-management.' + notice)}</p>}
    {error !== undefined && <div role="alert" className="space-y-2 text-error">
      <p className="break-words">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href={'/login?' + new URLSearchParams({ returnTo: '/version-management' })} className="text-primary hover:underline">{translate('observation.version-management.connect-to-project')}</Link>}
    </div>}
    {tags ? <>
      {kinds.map(([kind, title]) => {
        const matching = tags.filter(item => item.kind === kind);
        const groups = clusterTraceTagsByPrefix(matching, localeTag);
        return <section key={kind} className="space-y-3">
          <div className="flex items-center gap-3">
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${kind === 'version' ? 'bg-primary' : 'bg-success'}`} />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold">{title}</h2>
              <p className="mt-0.5 text-xs text-foreground-muted">
                {translate(kind === 'version' ? 'observation.version-management.version-hint' : 'observation.version-management.business-hint')}
              </p>
            </div>
            <Button variant="outline" size="sm" disabled={saving} onClick={() => openCreate(kind)}>
              <Plus size={14} />{translate(kind === 'version'
                ? 'observation.version-management.new-version-tag' : 'observation.version-management.new-business-tag')}
            </Button>
          </div>
          {groups.length ? <div className="grid items-start gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {groups.map(group => <article key={group.key} className="overflow-hidden rounded-md border border-border bg-card">
              <header className="flex items-start justify-between gap-3 border-b border-border bg-background-secondary px-4 py-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold">{group.prefix || translate('observation.version-management.ungrouped')}</h3>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground-muted">
                    <span>{translate('observation.version-management.tag-count')} <strong className="font-semibold text-foreground">{count(group.tags.length)}</strong></span>
                    <span>{translate('observation.version-management.trace-bindings')} <strong className="font-semibold text-foreground">{count(group.usageCount)}</strong></span>
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="h-7 shrink-0 gap-1 px-2 text-xs" disabled={saving}
                  onClick={() => openCreate(kind, group.prefix)}><Plus size={13} />
                  {translate(group.prefix ? 'observation.version-management.new-with-prefix' : 'observation.version-management.new-tag')}
                </Button>
              </header>
              <ul className="divide-y divide-border">
                {group.tags.map(tag => <li key={tag.id} className="flex items-start gap-3 px-4 py-3 hover:bg-background-secondary">
                  <span className="mt-1 size-2.5 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold" title={tag.name}>{tag.name}</p>
                    <p className="mt-1 line-clamp-2 break-words text-xs leading-5 text-foreground-secondary">
                      {tag.description || translate('observation.version-management.no-description')}
                    </p>
                    <p className="mt-1.5 text-[11px] text-foreground-muted">{translate('observation.version-management.trace-count')}{' '}
                      <strong className="font-semibold tabular-nums text-foreground">{count(tag.usageCount)}</strong>
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button type="button" variant="ghost" size="icon" className="size-7" disabled={saving}
                      aria-label={translate('observation.version-management.edit') + ' ' + tag.name} onClick={() => openEdit(tag)}><Pencil size={14} /></Button>
                    <Button type="button" variant="ghost" size="icon" className="size-7 text-error" disabled={saving}
                      aria-label={translate('observation.version-management.delete') + ' ' + tag.name} onClick={() => {
                        setDeleteTarget(tag);
                        setError(undefined);
                        deleteDialog.current?.showModal();
                      }}><Trash2 size={14} /></Button>
                  </div>
                </li>)}
              </ul>
            </article>)}
          </div> : <div className="overflow-hidden rounded-md border border-border bg-card">
            <EmptyState icon={Tag} title={translate(kind === 'version'
              ? 'observation.version-management.empty-version' : 'observation.version-management.empty-business')}
              description={translate('observation.version-management.empty-help')} />
          </div>}
        </section>;
      })}
    </> : error === undefined && <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-foreground-muted">
      <Loader2 className="size-4 animate-spin" aria-hidden />{translate('observation.version-management.querying-tags')}
    </div>}
    <dialog ref={editDialog} aria-labelledby="tag-edit-title" onClose={() => setDraft(undefined)}
      onCancel={event => { if (saving) event.preventDefault(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-foreground/25">
      {draft && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        const name = draft.data.name.trim();
        if (!name) {
          setError(new Error(translate('observation.version-management.enter-a-tag-name-web-tag-name-required')));
          return;
        }
        const description = draft.data.description.trim();
        void mutate('tag-saved', signal => api.save(projectId, { ...draft.data, name, description }, draft.id, signal));
      }}>
        <h2 id="tag-edit-title" className="text-base font-semibold">
          {translate(draft.id ? 'observation.version-management.edit-title' : 'observation.version-management.new-tag')}
        </h2>
        <p className="text-xs text-foreground-muted">{translate(draft.id
          ? 'observation.version-management.edit-help' : 'observation.version-management.create-help')}</p>
        <fieldset disabled={saving} className="grid gap-4">
          <label className="grid gap-1.5 font-medium">{translate('observation.version-management.name')}
            <Input required maxLength={80} placeholder={translate('observation.version-management.name-placeholder')}
              value={draft.data.name} onChange={event => setDraft({ ...draft, data: { ...draft.data, name: event.target.value } })} />
          </label>
          <label className="grid gap-1.5 font-medium">{translate('observation.version-management.description')}
            <textarea className="min-h-16 rounded-md border border-input bg-background px-3 py-2 text-sm"
              maxLength={300} placeholder={translate('observation.version-management.description-placeholder')}
              value={draft.data.description} onChange={event => setDraft({ ...draft, data: { ...draft.data, description: event.target.value } })} />
          </label>
          <div className="grid justify-items-start gap-1.5 font-medium">
            <span>{translate('observation.version-management.kind')}</span>
            <VersionSelect showLabel={false} label={translate('observation.version-management.kind')} value={draft.data.kind}
              options={kinds.map(([value, label]) => ({ value, label }))}
              onChange={kind => setDraft({ ...draft, data: { ...draft.data, kind } })} />
          </div>
          <div className="grid gap-2">
            <label htmlFor="version-tag-color" className="font-medium">{translate('observation.version-management.color')}</label>
            <div className="flex flex-wrap items-center gap-2">
              {colorSwatches.map(color => <button key={color} type="button" aria-label={color} aria-pressed={draft.data.color === color}
                className="size-7 rounded-md border border-border focus-visible:ring-2 focus-visible:ring-ring aria-pressed:scale-105 aria-pressed:border-foreground"
                style={{ backgroundColor: color }} onClick={() => setDraft({ ...draft, data: { ...draft.data, color } })} />)}
              <Input id="version-tag-color" className="h-8 w-12 p-1" type="color" value={draft.data.color}
                onChange={event => setDraft({ ...draft, data: { ...draft.data, color: event.target.value } })} />
            </div>
          </div>
          {draft.id && <p className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs leading-5 text-warning">
            {translate('observation.version-management.edit-impact')}
          </p>}
        </fieldset>
        {error !== undefined && <p role="alert" className="break-words text-error">{errorMessage(error)}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={() => editDialog.current?.close()}>{translate('common.cancel')}</Button>
          <Button type="submit" disabled={saving || !draft.data.name.trim()}>{translate(saving
            ? 'platform.registeredModelEditor.saving'
            : draft.id ? 'observation.version-management.save' : 'observation.version-management.create')}</Button>
        </div>
      </form>}
    </dialog>
    <dialog ref={deleteDialog} onClose={() => setDeleteTarget(undefined)} onCancel={event => { if (saving) event.preventDefault(); }}
      className="m-auto w-full max-w-sm space-y-3 rounded-lg border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-foreground/25"
      aria-label={translate('observation.version-management.delete')}>
      {deleteTarget && <>
        <h2 className="font-semibold">{translate('observation.version-management.delete-tag', { name: deleteTarget.name })}</h2>
        <div className="rounded-md border border-error-border bg-error-subtle px-3 py-2 text-xs leading-5 text-error">
          <p className="font-semibold">{translate('observation.version-management.delete-impact')}</p>
          <p>{translate('observation.version-management.remove-bindings', { count: count(deleteTarget.usageCount) })}</p>
          <p>{translate(deleteTarget.kind === 'version'
            ? 'observation.version-management.delete-version-impact' : 'observation.version-management.delete-business-impact')}</p>
        </div>
        {error !== undefined && <p role="alert" className="break-words text-error">{errorMessage(error)}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={() => deleteDialog.current?.close()}>{translate('common.cancel')}</Button>
          <Button type="button" variant="destructive" disabled={saving} onClick={() => void mutate('tag-deleted', signal => api.remove(projectId, deleteTarget.id, signal))}>
            {translate('observation.version-management.delete')}
          </Button>
        </div>
      </>}
    </dialog>
  </div>;
}

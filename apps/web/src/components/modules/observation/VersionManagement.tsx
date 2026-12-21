'use client';

import Link from 'next/link';
import { AlertTriangle, Loader2, Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { clusterTraceTagsByPrefix } from '@/lib/modules/observation/trace-tag-clustering';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { VersionSelect } from './VersionSelect';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createVersionManagementApi, type TagKind, type TraceTag, type TraceTagDraft } from '@/lib/api/modules/observation/version-management';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createVersionManagementApi();
const labels = (translate: Translate) => ({ version: translate('observation.version-management.version-tag'), business: translate('observation.version-management.business-tag') });
const colorSwatches = ['#6366f1', '#16a34a', '#0ea5e9', '#f59e0b', '#ef4444', '#8b5cf6', '#64748b'] as const;
const empty: TraceTagDraft = { name: '', description: '', kind: 'version', color: '#6366f1' };
type TagDialog = 'edit' | 'delete';
type TagChange = { id?: string; data: TraceTagDraft } | { deleteId: string };

function tagNameConflict(error: unknown): error is ApiRequestError & { details: { code: 'TRACE_TAG_NAME_CONFLICT' } } {
  return error instanceof ApiRequestError && error.details.code === 'TRACE_TAG_NAME_CONFLICT';
}

function TagRequestError({ error, id }: { error: unknown; id?: string }) {
  const { t } = useI18n();
  return <div id={id} role="alert" className="space-y-2 break-words text-sm text-error">
    <p>{tagNameConflict(error) ? t('web.errors.request.details', {
      message: t('observation.version-management.name-conflict'), code: error.details.code,
      errorId: error.details.error_id, requestId: error.details.request_id,
    }) : errorMessage(error)}</p>
    {error instanceof ApiRequestError && error.status === 401 &&
      <Link href={'/login?' + new URLSearchParams({ returnTo: '/version-management' })} className="text-primary hover:underline">
        {t('observation.version-management.connect-to-project')}
      </Link>}
  </div>;
}

export function VersionManagement({ projectId }: { projectId: string }) {
  const { t: translate, localeTag } = useI18n();
  const [tags, setTags] = useState<TraceTag[]>();
  const [draft, setDraft] = useState<{ id?: string; data: TraceTagDraft }>();
  const [deleteTarget, setDeleteTarget] = useState<TraceTag>();
  const editDialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const tagName = useRef<HTMLInputElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const [reloading, setReloading] = useState(0);
  const [loadError, setLoadError] = useState<unknown>();
  const [actionError, setActionError] = useState<unknown>();
  const [notice, setNotice] = useState<'tag-saved' | 'tag-deleted'>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const editing = draft !== undefined;
  const confirmingDelete = deleteTarget !== undefined;
  const nameConflict = tagNameConflict(actionError);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const dialog = editDialog.current;
    if (editing && dialog && !dialog.open) {
      dialog.showModal();
      tagName.current?.focus();
    }
  }, [editing]);
  useEffect(() => {
    const dialog = deleteDialog.current;
    if (confirmingDelete && dialog && !dialog.open) {
      dialog.showModal();
      cancelDelete.current?.focus();
    }
  }, [confirmingDelete]);
  useEffect(() => {
    const controller = new AbortController();
    listRequest.current = controller;
    api.tags(projectId, controller.signal).then(
      result => { if (!controller.signal.aborted) { setTags(result); setLoadError(undefined); } },
      failure => { if (!controller.signal.aborted) setLoadError(failure); },
    );
    return () => controller.abort();
  }, [projectId, reloading]);

  function refreshTags() {
    listRequest.current?.abort();
    setLoadError(undefined);
    setReloading(value => value + 1);
  }

  function closeDialog(kind: TagDialog) {
    if (kind === 'edit') {
      editDialog.current?.close();
      setDraft(undefined);
    } else {
      deleteDialog.current?.close();
      setDeleteTarget(undefined);
    }
    setActionError(undefined);
  }

  function dismissDialog(kind: TagDialog) {
    if (!request.current) closeDialog(kind);
  }

  function dismissBackdrop(event: MouseEvent<HTMLDialogElement>, kind: TagDialog) {
    if (event.target !== event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dismissDialog(kind);
  }

  async function mutate(change: TagChange) {
    if (request.current) return;
    const controller = new AbortController();
    const kind = 'deleteId' in change ? 'delete' : 'edit';
    const dialog = (kind === 'edit' ? editDialog : deleteDialog).current;
    const preventCancel = (event: Event) => event.preventDefault();
    function preventEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') event.preventDefault();
    }
    request.current = controller;
    dialog?.setAttribute('closedby', 'none');
    dialog?.addEventListener('cancel', preventCancel);
    document.addEventListener('keydown', preventEscape, true);
    setSaving(true);
    setActionError(undefined);
    setNotice(undefined);
    try {
      let id: string;
      let saved: TraceTag | undefined;
      if ('deleteId' in change) {
        id = change.deleteId;
        await api.remove(projectId, id, controller.signal);
      } else {
        saved = await api.saveDetails(projectId, change.data, change.id, controller.signal);
        id = saved.id;
      }
      if (controller.signal.aborted) return;
      refreshTags();
      setTags(current => {
        if (!current) return current;
        const remaining = current.filter(tag => tag.id !== id);
        return saved ? [...remaining, saved] : remaining;
      });
      closeDialog(kind);
      setNotice(kind === 'edit' ? 'tag-saved' : 'tag-deleted');
    } catch (failure) {
      if (!controller.signal.aborted) setActionError(failure);
    } finally {
      dialog?.removeAttribute('closedby');
      dialog?.removeEventListener('cancel', preventCancel);
      document.removeEventListener('keydown', preventEscape, true);
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const kinds = Object.entries(labels(translate)) as [TagKind, string][];
  const count = (value: number) => value.toLocaleString(localeTag);

  function openCreate(kind: TagKind, prefix?: string | null) {
    setDraft({ data: { ...empty, name: prefix ? prefix + '_' : '', kind } });
    setActionError(undefined);
  }

  function openEdit(tag: TraceTag) {
    setDraft({ id: tag.id, data: { name: tag.name, kind: tag.kind,
      color: /^#[0-9a-f]{6}$/i.test(tag.color) ? tag.color : empty.color, description: tag.description ?? '' } });
    setActionError(undefined);
  }

  function updateDraft(fields: Partial<TraceTagDraft>) {
    setDraft(current => current && { ...current, data: { ...current.data, ...fields } });
    if (nameConflict && (fields.name !== undefined || fields.kind !== undefined)) setActionError(undefined);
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
    {loadError !== undefined && <div className="space-y-2">
      <TagRequestError error={loadError} />
      <Button type="button" variant="outline" size="sm" disabled={saving} onClick={refreshTags}>
        {translate('observation.version-management.retry-loading')}
      </Button>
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
                        setActionError(undefined);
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
    </> : loadError === undefined && <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-foreground-muted">
      <Loader2 className="size-4 animate-spin" aria-hidden />{translate('observation.version-management.querying-tags')}
    </div>}
    <dialog ref={editDialog} aria-labelledby="tag-edit-title" aria-describedby="tag-edit-description" aria-busy={saving && editing}
      onCancel={event => { event.preventDefault(); dismissDialog('edit'); }} onClick={event => dismissBackdrop(event, 'edit')}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto overscroll-contain rounded-lg border border-card-border bg-card p-6 text-foreground shadow-lg backdrop:bg-[var(--overlay-bg)]">
      {draft && <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        const name = draft.data.name.trim();
        if (!name) {
          setActionError(new Error(translate('observation.version-management.enter-a-tag-name-web-tag-name-required')));
          return;
        }
        const description = draft.data.description.trim();
        void mutate({ id: draft.id, data: { ...draft.data, name, description } });
      }}>
        <header className="space-y-1.5 pr-6">
          <h2 id="tag-edit-title" className="text-base font-semibold">
            {translate(draft.id ? 'observation.version-management.edit-title' : 'observation.version-management.new-tag')}
          </h2>
          <p id="tag-edit-description" className="text-sm text-foreground-secondary">{translate(draft.id
            ? 'observation.version-management.edit-help' : 'observation.version-management.create-help')}</p>
          <Button type="button" variant="ghost" size="icon" className="absolute right-4 top-4 size-7" disabled={saving}
            aria-label={translate('common.close')} onClick={() => dismissDialog('edit')}><X aria-hidden /></Button>
        </header>
        <fieldset disabled={saving} className="grid gap-4">
          <label className="grid gap-1.5 font-medium">{translate('observation.version-management.name')}
            <Input ref={tagName} required maxLength={80} placeholder={translate('observation.version-management.name-placeholder')}
              aria-invalid={nameConflict || undefined} aria-describedby={nameConflict ? 'tag-edit-error' : undefined}
              value={draft.data.name} onChange={event => updateDraft({ name: event.target.value })} />
          </label>
          <label className="grid gap-1.5 font-medium">{translate('observation.version-management.description')}
            <textarea className="min-h-16 rounded-md border border-input bg-background px-3 py-2 text-sm"
              maxLength={300} placeholder={translate('observation.version-management.description-placeholder')}
              value={draft.data.description} onChange={event => updateDraft({ description: event.target.value })} />
          </label>
          <div className="grid justify-items-start gap-1.5 font-medium">
            <span>{translate('observation.version-management.kind')}</span>
            <VersionSelect showLabel={false} label={translate('observation.version-management.kind')} value={draft.data.kind}
              options={kinds.map(([value, label]) => ({ value, label }))}
              onChange={kind => updateDraft({ kind })} />
          </div>
          <div className="grid gap-2">
            <label htmlFor="version-tag-color" className="font-medium">{translate('observation.version-management.color')}</label>
            <div className="flex flex-wrap items-center gap-2">
              {colorSwatches.map(color => <button key={color} type="button" aria-label={color} aria-pressed={draft.data.color === color}
                className="size-7 rounded-md border border-border focus-visible:ring-2 focus-visible:ring-ring aria-pressed:scale-105 aria-pressed:border-foreground"
                style={{ backgroundColor: color }} onClick={() => updateDraft({ color })} />)}
              <Input id="version-tag-color" className="h-8 w-12 p-1" type="color" value={draft.data.color}
                onChange={event => updateDraft({ color: event.target.value })} />
            </div>
          </div>
          {draft.id && <p className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs leading-5 text-warning">
            {translate('observation.version-management.edit-impact')}
          </p>}
        </fieldset>
        {actionError !== undefined && <TagRequestError id="tag-edit-error" error={actionError} />}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" disabled={saving} onClick={() => dismissDialog('edit')}>{translate('common.cancel')}</Button>
          <Button type="submit" disabled={saving || !draft.data.name.trim()}>{translate(saving
            ? 'platform.registeredModelEditor.saving'
            : draft.id ? 'observation.version-management.save' : 'observation.version-management.create')}</Button>
        </div>
      </form>}
    </dialog>
    <dialog ref={deleteDialog} aria-labelledby="tag-delete-title" aria-describedby="tag-delete-description tag-delete-impact" aria-busy={saving && confirmingDelete}
      onCancel={event => { event.preventDefault(); dismissDialog('delete'); }} onClick={event => dismissBackdrop(event, 'delete')}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-lg border border-card-border bg-card p-6 text-foreground shadow-lg backdrop:bg-[var(--overlay-bg)]">
      {deleteTarget && <>
        <header className="space-y-1.5 pr-6">
          <h2 id="tag-delete-title" className="flex items-center gap-2 text-base font-semibold">
            <AlertTriangle className="size-4" aria-hidden />{translate('observation.version-management.delete-confirmation')}
          </h2>
          <p id="tag-delete-description" className="break-words text-sm text-foreground-secondary">
            {translate('observation.version-management.delete-description', { name: deleteTarget.name })}
          </p>
          <Button type="button" variant="ghost" size="icon" className="absolute right-4 top-4 size-7" disabled={saving}
            aria-label={translate('common.close')} onClick={() => dismissDialog('delete')}><X aria-hidden /></Button>
        </header>
        <div id="tag-delete-impact" className="space-y-1 rounded-md border border-error-border bg-error-subtle px-3 py-2 text-xs leading-5 text-error">
          <p className="font-semibold">{translate('observation.version-management.delete-impact')}</p>
          <p>{translate('observation.version-management.remove-bindings', { count: count(deleteTarget.usageCount) })}</p>
          <p>{translate(deleteTarget.kind === 'version'
            ? 'observation.version-management.delete-version-impact' : 'observation.version-management.delete-business-impact')}</p>
        </div>
        {actionError !== undefined && <TagRequestError error={actionError} />}
        <div className="flex justify-end gap-2 pt-2">
          <Button ref={cancelDelete} type="button" variant="outline" disabled={saving} onClick={() => dismissDialog('delete')}>{translate('common.cancel')}</Button>
          <Button type="button" className="bg-error text-error-foreground hover:bg-error/90" disabled={saving}
            onClick={() => void mutate({ deleteId: deleteTarget.id })}>
            {translate(saving ? 'observation.version-management.deleting' : 'observation.version-management.delete')}
          </Button>
        </div>
      </>}
    </dialog>
  </div>;
}

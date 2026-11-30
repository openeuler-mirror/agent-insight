'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { createVersionManagementApi, type TagKind, type TraceTag, type TraceTagDraft } from '@/lib/api/version-management';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createVersionManagementApi();
const labels = (translate: Translate) => ({ version: translate('observation.version-management.version-tag'), business: translate('observation.version-management.business-tag') });
const empty: TraceTagDraft = { name: '', description: '', kind: 'version', color: '#6366f1' };

export function VersionManagement({ projectId }: { projectId: string }) {
  const { t: translate } = useI18n();
  const [tags, setTags] = useState<TraceTag[]>();
  const [draft, setDraft] = useState<{ id?: string; data: TraceTagDraft }>();
  const [kind, setKind] = useState<TagKind>('version');
  const [reloading, setReloading] = useState(0);
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    api.tags(projectId, controller.signal).then(
      result => { if (!controller.signal.aborted) setTags(result); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    );
    return () => controller.abort();
  }, [projectId, reloading]);

  async function mutate(action: (signal: AbortSignal) => Promise<unknown>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError(undefined);
    try {
      await action(controller.signal);
      if (controller.signal.aborted) return;
      setDraft(undefined);
      setReloading(value => value + 1);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <div className="space-y-4 text-sm">
    {error !== undefined && <div role="alert" className="space-y-2 text-error">
      <p className="break-words">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href="/login" className="text-primary hover:underline">{translate('observation.version-management.connect-to-project')}</Link>}
    </div>}
    {tags && <div className="flex flex-wrap items-center gap-2">
      {Object.entries(labels(translate)).map(([value, label]) => <Button key={value} variant="outline" type="button"
        aria-pressed={kind === value} disabled={saving} onClick={() => { setKind(value as TagKind); setDraft(undefined); }}>{label}</Button>)}
      <Button type="button" disabled={saving} onClick={() => setDraft({ data: { ...empty, kind } })}>{translate('observation.version-management.create')}{labels(translate)[kind]}</Button>
    </div>}
    {draft && <form className="max-w-xl space-y-3 rounded-md border border-border p-4" onSubmit={event => {
      event.preventDefault();
      const name = draft.data.name.trim();
      if (!name) {
        setError(new Error(translate('observation.version-management.enter-a-tag-name-web-tag-name-required')));
        return;
      }
      void mutate(signal => api.save(projectId, { ...draft.data, name }, draft.id, signal));
    }}>
      <fieldset disabled={saving} className="space-y-2">
        <label className="block">{translate('observation.version-management.name')}<Input required value={draft.data.name} onChange={event => setDraft({
          ...draft, data: { ...draft.data, name: event.target.value },
        })} /></label>
        <label className="block">{translate('observation.version-management.description')}<Input value={draft.data.description} onChange={event => setDraft({
          ...draft, data: { ...draft.data, description: event.target.value },
        })} /></label>
        <label className="flex items-center gap-2">{translate('observation.version-management.color')}<Input className="w-16" type="color" value={draft.data.color}
          onChange={event => setDraft({ ...draft, data: { ...draft.data, color: event.target.value } })} /></label>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{translate('observation.version-management.save')}</Button>
        <Button type="button" variant="outline" disabled={saving} onClick={() => setDraft(undefined)}>{translate('observation.version-management.cancel')}</Button>
      </div>
    </form>}
    {tags ? <ul className="space-y-2">
      {tags.filter(item => item.kind === kind).sort((left, right) => left.name.localeCompare(right.name)).map(tag => (
        <li className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3" key={tag.id}>
          <div className="min-w-0">
            <p className="break-words font-medium">{tag.name}</p>
            <p className="break-words text-foreground-muted">{tag.description ? `${tag.description} · ` : ''}{tag.usageCount}{" "}{translate('observation.version-management.traces')}</p>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={saving}
              onClick={() => setDraft({ id: tag.id, data: { name: tag.name, kind: tag.kind,
                color: /^#[0-9a-f]{6}$/i.test(tag.color) ? tag.color : empty.color, description: tag.description ?? '' } })}>{translate('observation.version-management.edit')}</Button>
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => {
              if (window.confirm(translate('observation.version-management.delete-tag', { name: String(tag.name) }))) void mutate(signal => api.remove(projectId, tag.id, signal));
            }}>{translate('observation.version-management.delete')}</Button>
          </div>
        </li>
      ))}
      {!tags.some(item => item.kind === kind) && <li className="text-foreground-muted">{translate('observation.version-management.none-yet')}{labels(translate)[kind]}。</li>}
    </ul> : error === undefined && <p role="status" className="text-foreground-muted">{translate('observation.version-management.querying-tags')}</p>}
  </div>;
}

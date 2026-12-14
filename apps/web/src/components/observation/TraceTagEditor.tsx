'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createTraceOperations, type ExecutionTag } from '@/lib/api/trace-operations';
import { createVersionManagementApi, type TagKind, type TraceTag } from '@/lib/api/version-management';
import { errorMessage } from '@/lib/errors/api-request';
import { useI18n } from '@/i18n/provider';

const api = createTraceOperations();
const catalog = createVersionManagementApi();

export function TraceTagEditor({ projectId, traceId }: { projectId: string; traceId: string }) {
  const { t: translate } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <section className="space-y-3 border-b border-border p-4">
      <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {open ? translate('observation.trace-tag-editor.collapse-tag-editor') : translate('observation.trace-tag-editor.edit-execution-tags')}
      </Button>
      {open && <TraceExecutionTagForm projectId={projectId} traceId={traceId} />}
    </section>
  );
}

export function TraceExecutionTagForm({ projectId, traceId, executionId: listedExecutionId, onChanged }: {
  projectId: string; traceId: string; executionId?: string; onChanged?: (tags: ExecutionTag[]) => void;
}) {
  const { t: translate } = useI18n();
  const [executionId, setExecutionId] = useState<string>();
  const [attached, setAttached] = useState<ExecutionTag[]>([]);
  const [available, setAvailable] = useState<TraceTag[]>([]);
  const [draft, setDraft] = useState<string[]>([]);
  const [pendingTag, setPendingTag] = useState('');
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const mutation = useRef<AbortController | null>(null);

  function apply(tags: ExecutionTag[]) {
    setAttached(tags);
    setDraft(tags.map(tag => tag.id));
  }

  useEffect(() => {
    const active = new AbortController();
    async function load() {
      try {
        const id = listedExecutionId ?? await api.findExecution(projectId, traceId, active.signal);
        const [tags, inventory] = await Promise.all([api.tags(projectId, id, active.signal), catalog.tags(projectId, active.signal)]);
        if (active.signal.aborted) return;
        apply(tags);
        setAvailable(inventory);
        setExecutionId(id);
      } catch (failure) {
        if (!active.signal.aborted) setError(failure);
      } finally {
        if (!active.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => { active.abort(); mutation.current?.abort(); };
  }, [projectId, traceId, listedExecutionId]);

  async function change(run: (signal: AbortSignal) => Promise<ExecutionTag[]>) {
    if (mutation.current) return;
    const active = mutation.current = new AbortController();
    setError(undefined);
    setBusy(true);
    try {
      const tags = await run(active.signal);
      if (!active.signal.aborted) {
        apply(tags);
        onChanged?.(tags);
      }
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      mutation.current = null;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    if (!name) { setError(new Error(translate('observation.trace-tag-editor.enter-a-tag-name-web-tag-name-required'))); return; }
    const kind = data.get('kind') === 'business' ? 'business' as const : 'version' as const;
    const color = String(data.get('color'));
    void change(async signal => {
      const tag = { name, kind, color, description: '' };
      const tagId = await catalog.save(projectId, tag, undefined, signal);
      if (!signal.aborted) {
        setAvailable(previous => [...previous, { ...tag, id: tagId, usageCount: 0 }]);
        setCreating(false);
        setPendingTag(tagId);
      }
      return api.addTags(projectId, id, [tagId], signal);
    });
  }

  const assigned = new Set(attached.map(tag => tag.id));
  const selected = new Set(draft);
  const changed = assigned.size !== selected.size || draft.some(id => !assigned.has(id));
  const all = [...new Map([...attached, ...available].map(tag => [tag.id, tag])).values()];
  return <div className="space-y-3 text-sm">
    {loading && <p role="status" className="text-foreground-muted">{translate('observation.trace-tag-editor.querying-tags')}</p>}
    {error !== undefined && <p role="alert" className="break-words text-error">{errorMessage(error)}</p>}
    {executionId && <>
      {attached.length > 0 && <ul className="flex flex-wrap gap-2">
        {attached.map(tag => <li key={tag.id} className="flex items-center gap-1 rounded-md border border-border px-2">
          <Link className="text-primary hover:underline" href={`/trace?${new URLSearchParams({ view: 'search', tagIds: tag.id })}`}>{tag.name}</Link>
          <Button size="sm" variant="ghost" disabled={busy || changed} aria-label={translate('observation.trace-tag-editor.remove-tag', { name: String(tag.name) })}
            onClick={() => void change(signal => api.removeTag(projectId, executionId, tag.id, signal))}>{translate('observation.trace-tag-editor.remove')}</Button>
        </li>)}
      </ul>}
      {all.length > 0 && <fieldset disabled={busy} className="grid gap-1 rounded-md border border-border p-2">
        <legend className="px-1">{translate('observation.trace-tag-editor.select-all-tags-to-link')}</legend>
        <div className="grid max-h-40 gap-1 overflow-auto sm:grid-cols-2">
          {all.map(tag => <label key={tag.id} className="flex items-center gap-2">
            <input type="checkbox" checked={selected.has(tag.id)} onChange={event => {
              setDraft(event.target.checked ? [...draft, tag.id] : draft.filter(id => id !== tag.id));
            }} />{tag.name}
          </label>)}
        </div>
        <Button size="sm" className="justify-self-start" disabled={!changed} onClick={() => {
          void change(signal => api.replaceTags(projectId, executionId, draft, signal));
        }}>{translate('observation.trace-tag-editor.save-tags')}</Button>
      </fieldset>}
      {available.some(tag => !assigned.has(tag.id)) && <div className="flex flex-wrap items-center gap-2">
        <select aria-label={translate('observation.trace-tag-editor.add-an-existing-tag')} value={pendingTag} disabled={busy || changed}
          className="h-8 rounded-md border border-input bg-background px-2"
          onChange={event => setPendingTag(event.target.value)}>
          <option value="">{translate('observation.trace-tag-editor.add-an-existing-tag')}</option>
          {available.filter(tag => !assigned.has(tag.id)).map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
        </select>
        <Button size="sm" variant="outline" disabled={busy || changed || !pendingTag || assigned.has(pendingTag)} onClick={() => {
          void change(signal => api.addTags(projectId, executionId, [pendingTag], signal));
        }}>{translate('observation.trace-tag-editor.add')}</Button>
      </div>}
      <Button size="sm" variant="outline" disabled={busy || changed} onClick={() => setCreating(value => !value)}>
        {creating ? translate('observation.trace-tag-editor.cancel-creation') : translate('observation.trace-tag-editor.create-and-link-a-tag')}
      </Button>
      {creating && <form className="flex flex-wrap items-center gap-2" onSubmit={event => create(event, executionId)}>
        <Input name="name" className="w-44" aria-label={translate('observation.trace-tag-editor.new-tag-name')} maxLength={120} required disabled={busy} />
        <select name="kind" aria-label={translate('observation.trace-tag-editor.label-type')} disabled={busy} className="h-9 rounded-md border border-input bg-background px-2">
          {(['version', 'business'] satisfies TagKind[]).map(kind => <option key={kind} value={kind}>{kind === 'version' ? translate('observation.trace-tag-editor.version') : translate('observation.trace-tag-editor.business')}</option>)}
        </select>
        <Input name="color" type="color" aria-label={translate('observation.trace-tag-editor.tag-color')} className="w-14" defaultValue="#6366f1" disabled={busy} />
        <Button size="sm" type="submit" disabled={busy || changed}>{translate('observation.trace-tag-editor.create-and-bind')}</Button>
      </form>}
    </>}
  </div>;
}

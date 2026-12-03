'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/provider';
import { createAgentEvaluationVersionApi, type AgentEvaluationVersion } from '@/lib/api/agent-evaluation-versions';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

const api = createAgentEvaluationVersionApi();
const field = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm';

export function AgentEvaluationVersions({ projectId, platform, name }: { projectId: string; platform: string; name: string }) {
  const { t, localeTag } = useI18n();
  const title = useId();
  const panel = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController>(undefined);
  const receipt = useRef<{ content: string; key: string }>(undefined);
  const [versions, setVersions] = useState<AgentEvaluationVersion[]>();
  const [revision, setRevision] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const [externalVersion, setExternalVersion] = useState('');
  const [error, setError] = useState<unknown>();
  const selected = versions?.find(item => item.revision === revision);

  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    request.current?.abort();
    const active = new AbortController();
    request.current = active;
    setVersions(undefined);
    setError(undefined);
    try {
      const result = await api.list(projectId, { platform, agentName: name }, active.signal);
      if (active.signal.aborted) return;
      setVersions(result.versions);
      setRevision(result.versions[0]?.revision);
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      if (request.current === active) request.current = undefined;
    }
  }

  function open() {
    setAdding(false);
    panel.current?.showModal();
    void load();
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || !note.trim()) return;
    const active = new AbortController();
    request.current = active;
    setPending(true);
    setError(undefined);
    try {
      const draft = { platform, agentName: name, note: note.trim(), externalVersion: externalVersion.trim() || undefined };
      const content = JSON.stringify(draft);
      if (receipt.current?.content !== content) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        const key = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
        receipt.current = { content, key };
      }
      const version = await api.register(projectId, draft, receipt.current.key, active.signal);
      if (active.signal.aborted) return;
      setVersions(current => [version, ...(current ?? []).filter(item => item.revision !== version.revision)]);
      setRevision(version.revision);
      receipt.current = undefined;
      setNote('');
      setExternalVersion('');
      setAdding(false);
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.details.code === 'AGENT_EVALUATION_VERSION_KEY_CONFLICT') receipt.current = undefined;
      if (!active.signal.aborted) setError(failure);
    } finally {
      if (request.current === active) request.current = undefined;
      if (!active.signal.aborted) setPending(false);
    }
  }

  return <>
    <Button type="button" size="sm" variant="outline" onClick={open}>{t('evaluation.agentVersions.title')}</Button>
    <dialog ref={panel} aria-labelledby={title} onClose={() => request.current?.abort()}
      onCancel={event => { if (pending) event.preventDefault(); }}
      className="m-auto w-11/12 max-w-lg rounded-xl border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-foreground/25">
      <h2 id={title} className="text-base font-semibold">{adding ? t('evaluation.agentVersions.registerTitle') : name + ' · ' + t('evaluation.agentVersions.title')}</h2>
      <p className="mb-4 mt-1 text-xs text-foreground-muted">{t('evaluation.agentVersions.description', { platform })}</p>
      {error !== undefined && <p role="alert" className="mb-3 break-words text-sm text-error">{errorMessage(error)}</p>}
      {adding ? <form className="space-y-3" onSubmit={register}>
        <label className="block text-sm">{t('evaluation.agentVersions.externalVersionOptional')}
          <Input className="mt-1" value={externalVersion} maxLength={200} disabled={pending} onChange={event => setExternalVersion(event.target.value)} />
        </label>
        <label className="block text-sm">{t('evaluation.agentVersions.changeNote')}
          <textarea className={field + ' mt-1'} value={note} maxLength={2000} rows={3} required disabled={pending}
            placeholder={t('evaluation.agentVersions.changePlaceholder')} onChange={event => setNote(event.target.value)} />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => {
            setAdding(false);
            setError(undefined);
          }}>{t('common.cancel')}</Button>
          <Button type="submit" size="sm" disabled={pending || !note.trim()}>
            {t(pending ? 'evaluation.agentVersions.registering' : 'evaluation.agentVersions.register')}
          </Button>
        </div>
      </form> : <>
        {versions ? <div className="space-y-3">
          <label className="block text-sm">{t('evaluation.agentVersions.version')}
            <select className={field + ' mt-1'} value={revision} onChange={event => setRevision(event.target.value)}>
              {versions.map((item, index) => <option key={item.revision} value={item.revision}>
                {index === 0 ? t('evaluation.agentVersions.latest', { version: item.revision }) : 'v' + item.revision}
              </option>)}
            </select>
          </label>
          {selected?.source === 'baseline' && <p className="text-xs text-foreground-muted">{t('evaluation.agentVersions.baseline')}</p>}
          {selected?.source === 'declaration' && <dl className="space-y-2 rounded-md border border-border p-3 text-sm">
            {selected.externalVersion && <div><dt className="text-foreground-muted">{t('evaluation.agentVersions.externalVersion')}</dt><dd>{selected.externalVersion}</dd></div>}
            <div><dt className="text-foreground-muted">{t('evaluation.agentVersions.changeNote')}</dt><dd className="whitespace-pre-wrap break-words">{selected.note}</dd></div>
            {selected.registeredAt && <div><dt className="text-foreground-muted">{t('evaluation.agentVersions.registeredAt')}</dt><dd>{new Date(selected.registeredAt).toLocaleString(localeTag)}</dd></div>}
          </dl>}
        </div> : error === undefined && <p role="status" className="text-sm text-foreground-muted">{t('common.loading')}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => panel.current?.close()}>{t('common.close')}</Button>
          {error !== undefined && <Button type="button" size="sm" variant="outline" onClick={() => void load()}>{t('evaluation.agentVersions.reload')}</Button>}
          {versions && <Button type="button" size="sm" onClick={() => setAdding(true)}>{t('evaluation.agentVersions.newVersion')}</Button>}
        </div>
      </>}
    </dialog>
  </>;
}

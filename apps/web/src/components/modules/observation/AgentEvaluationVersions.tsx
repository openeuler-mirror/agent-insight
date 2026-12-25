'use client';

import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { MenuSelect } from '@/components/shared/ui/menu-select';
import { useI18n } from '@/i18n/provider';
import { createAgentEvaluationVersionApi, type AgentEvaluationVersion } from '@/lib/api/modules/evaluation/agent-evaluation-versions';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';

const api = createAgentEvaluationVersionApi();
const dialogClass = 'm-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-auto overscroll-contain rounded-lg border border-card-border bg-card p-6 text-foreground shadow-lg backdrop:bg-black/40';
const closeClass = 'absolute top-4 right-4 rounded-sm opacity-70 outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40';

export function AgentEvaluationVersions({ projectId, platform, name }: { projectId: string; platform: string; name: string }) {
  const { t } = useI18n();
  const title = useId();
  const panel = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController>(undefined);
  const [versions, setVersions] = useState<AgentEvaluationVersion[]>();
  const [revision, setRevision] = useState<string>();
  const [readError, setReadError] = useState<unknown>();
  const selected = versions?.find(item => item.revision === revision);

  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    request.current?.abort();
    const active = new AbortController();
    request.current = active;
    setVersions(undefined);
    setReadError(undefined);
    try {
      const result = await api.list(projectId, { platform, agentName: name }, active.signal);
      if (active.signal.aborted) return;
      setVersions(result.versions);
      setRevision(result.versions[0]?.revision);
    } catch (failure) {
      if (!active.signal.aborted) setReadError(failure);
    } finally {
      if (request.current === active) request.current = undefined;
    }
  }

  function open() {
    panel.current?.showModal();
    void load();
  }

  return <>
    <Button type="button" size="sm" variant="outline" onClick={open}>{t('evaluation.agentVersions.title')}</Button>
    <dialog ref={panel} closedby="any" aria-labelledby={title} aria-describedby={title + '-description'}
      onClose={event => {
        if (!event.currentTarget.open) request.current?.abort();
      }} className={dialogClass}>
      <div className="space-y-1.5 pr-6">
        <h2 id={title} className="text-base font-semibold">{name} · {t('evaluation.agentVersions.title')}</h2>
        <p id={title + '-description'} className="text-sm text-foreground-secondary">{t('evaluation.agentVersions.description', { platform })}</p>
      </div>
      <button type="button" className={closeClass} aria-label={t('common.close')} onClick={() => panel.current?.close()}>
        <X className="size-4" aria-hidden />
      </button>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {versions && selected && <MenuSelect title={t('evaluation.agentVersions.version')} value={selected.revision} change={setRevision}
          choices={versions.map((item, index) => ({
            value: item.revision, label: index === 0 ? t('evaluation.agentVersions.latest', { version: item.revision }) : 'v' + item.revision,
          }))} />}
        {versions ? <>
          {!selected && <p className="text-xs text-foreground-muted">{t('evaluation.agentVersions.noVersions')}</p>}
          <AgentVersionRegistration projectId={projectId} platform={platform} name={name} onRegistered={version => {
            setVersions(current => [version, ...(current ?? []).filter(item => item.revision !== version.revision)]
              .sort((a, b) => Number(b.revision) - Number(a.revision)));
            setRevision(version.revision);
          }} />
          {selected?.note && <span className="min-w-0 max-w-xs truncate text-xs text-foreground-muted" title={selected.note}>{selected.note}</span>}
        </> : readError === undefined && <p role="status" className="text-xs text-foreground-muted">{t('common.loading')}</p>}
        {readError !== undefined && <>
          <p role="alert" className="break-words text-xs text-error">{errorMessage(readError)}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void load()}>{t('evaluation.agentVersions.reload')}</Button>
        </>}
      </div>
    </dialog>
  </>;
}

export function AgentVersionRegistration({ projectId, platform, name, onRegistered }: {
  projectId: string; platform: string; name: string; onRegistered(version: AgentEvaluationVersion): void;
}) {
  const { t } = useI18n();
  const title = useId();
  const request = useRef<AbortController>(undefined);
  const registration = useRef<HTMLDialogElement>(null);
  const receipt = useRef<{ content: string; key: string }>(undefined);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const [externalVersion, setExternalVersion] = useState('');
  const [registrationError, setRegistrationError] = useState<unknown>();

  useEffect(() => () => request.current?.abort(), []);

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (request.current || !note.trim()) return;
    const active = new AbortController();
    request.current = active;
    setPending(true);
    setRegistrationError(undefined);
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
      receipt.current = undefined;
      setNote('');
      setExternalVersion('');
      registration.current?.close();
      onRegistered(version);
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.details.code === 'AGENT_EVALUATION_VERSION_KEY_CONFLICT') receipt.current = undefined;
      if (!active.signal.aborted) setRegistrationError(failure);
    } finally {
      if (request.current === active) request.current = undefined;
      if (!active.signal.aborted) setPending(false);
    }
  }

  return <>
    <Button type="button" size="sm" variant="outline" onClick={() => {
      setRegistrationError(undefined);
      registration.current?.showModal();
    }}>{t('evaluation.agentVersions.newVersion')}</Button>
    {typeof document !== 'undefined' && createPortal(
      <dialog ref={registration} closedby={pending ? 'none' : 'any'} aria-labelledby={title + '-register'}
        aria-describedby={title + '-register-description'} className={dialogClass}
        onCancel={event => { if (pending) event.preventDefault(); }}>
        <div className="space-y-1.5 pr-6">
          <h2 id={title + '-register'} className="text-base font-semibold">{t('evaluation.agentVersions.registerTitle')}</h2>
          <p id={title + '-register-description'} className="text-sm text-foreground-secondary">{t('evaluation.agentVersions.registerDescription')}</p>
        </div>
        <button type="button" className={closeClass} disabled={pending} aria-label={t('common.close')}
          onClick={() => registration.current?.close()}><X className="size-4" aria-hidden /></button>
        <form className="mt-4 space-y-4" onSubmit={register}>
          <label className="grid gap-2 text-sm">{t('evaluation.agentVersions.externalVersionOptional')}
            <Input value={externalVersion} maxLength={200} disabled={pending} onChange={event => setExternalVersion(event.target.value)} />
          </label>
          <label className="grid gap-2 text-sm">{t('evaluation.agentVersions.changeNote')}
            <textarea className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={note} maxLength={2000} rows={3} required
              disabled={pending} placeholder={t('evaluation.agentVersions.changePlaceholder')} onChange={event => setNote(event.target.value)} />
          </label>
          {registrationError !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(registrationError)}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => registration.current?.close()}>{t('common.cancel')}</Button>
            <Button type="submit" size="sm" disabled={pending || !note.trim()}>
              {t(pending ? 'evaluation.agentVersions.registering' : 'evaluation.agentVersions.register')}
            </Button>
          </div>
        </form>
      </dialog>, document.body)}
  </>;
}

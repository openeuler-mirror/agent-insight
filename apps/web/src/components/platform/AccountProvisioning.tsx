'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createAccountSettingsClient, type AccountImportResult, type ActivationCredential } from '@/lib/api/account-settings';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';

const api = createAccountSettingsClient();
const aliases = new Set(['username', 'account', '账号', '账号名']);
const skipLabels = (t: Translate) => ({ invalid: t('platform.accountProvisioning.invalidUsername'), exists: t('accounts.batchReasonExists'), admin_confirmation_required: t('platform.accountProvisioning.confirmTheAdministratorAccountSeparately') });

function parseAccounts(raw: string): string[] {
  const lines = raw.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (aliases.has(lines[0]?.trim().toLowerCase())) lines.shift();
  return [...new Set(lines.join('\n').split(/[\s,;]+/).filter(Boolean).map(item => item.toLowerCase()))];
}

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob(['\uFEFFusername\r\nalice@example.com\r\nbob@example.com\r\n'], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'account-import-template.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Credential({ value, includeUsername }: { value: ActivationCredential; includeUsername?: boolean }) {
  const { t } = useI18n();
  const [revealed, setRevealed] = useState(false);
  const [status, setStatus] = useState('');
  return (
    <li className="space-y-2 rounded-md border border-border p-3 text-sm">
      <p className="break-words font-medium">{value.username}</p>
      {revealed && <code className="block break-all">{value.initialPassword}</code>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setRevealed(current => !current)}>{revealed ? t('platform.accountProvisioning.hideTemporaryPassword') : t('platform.accountProvisioning.showTemporaryPassword')}</Button>
        <Button type="button" variant="outline" size="sm" onClick={async () => {
          try {
            await navigator.clipboard.writeText(includeUsername ? `${value.username}\n${value.initialPassword}` : value.initialPassword);
            setStatus(t('platform.accountProvisioning.copiedToClipboard'));
          } catch {
            setStatus(t('platform.accountProvisioning.couldNotCopyShowThePasswordAndCopy'));
          }
        }}>{t('common.copy')}</Button>
        {status && <p role="status" className="text-xs text-foreground-muted">{status}</p>}
      </div>
    </li>
  );
}

export function AccountProvisioning({ enabled, changed, activity }: { enabled: boolean; changed: () => void; activity: (active: boolean) => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'admin' | 'created' | 'batch'>();
  const [username, setUsername] = useState('');
  const [raw, setRaw] = useState('');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<AccountImportResult>();
  const dialog = useRef<HTMLDialogElement>(null);
  const accountInput = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const write = useRef<AbortController>(undefined);
  const active = Boolean(mode) || busy;
  const locked = busy || reading;

  useEffect(() => { activity(active); }, [active, activity]);
  useEffect(() => () => write.current?.abort(), []);

  useEffect(() => {
    if (!mode) return;
    function preventEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && dialog.current?.open && (reading || write.current)) event.preventDefault();
    }
    document.addEventListener('keydown', preventEscape, true);
    return () => document.removeEventListener('keydown', preventEscape, true);
  }, [mode, reading]);

  useEffect(() => {
    const element = dialog.current;
    if (!mode || !element) return;
    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
  }, [mode]);

  function dismissDialog() {
    if (locked || write.current) return;
    const opener = mode === 'batch' ? importButton.current : accountInput.current;
    dialog.current?.close();
    setMode(undefined);
    setRaw('');
    setError(undefined);
    setResult(undefined);
    opener?.focus();
  }

  async function submit(kind: 'one' | 'batch', acknowledgeAdmin = false) {
    if (write.current || reading || !enabled) return;
    const usernames = kind === 'batch' ? parseAccounts(raw) : [username.trim()].filter(Boolean);
    if (usernames.length === 0 || usernames.length > 200) {
      setError(new Error(t('platform.accountProvisioning.enterBetween1And200Usernames')));
      return;
    }

    const request = new AbortController();
    write.current = request;
    setBusy(true);
    setError(undefined);
    try {
      const next = kind === 'batch'
        ? await api.importAccounts(usernames, request.signal)
        : { created: [await api.createAccount(usernames[0], acknowledgeAdmin, request.signal)], skipped: [] };
      if (request.signal.aborted) return;
      setResult(next);
      if (kind === 'one') {
        setUsername('');
        setMode('created');
      }
      changed();
    } catch (failure) {
      if (request.signal.aborted) return;
      if (kind === 'one' && !acknowledgeAdmin && failure instanceof ApiRequestError &&
          failure.status === 409 && failure.details.code.toLowerCase() === 'admin_confirmation_required') {
        setMode('admin');
      } else {
        setError(failure);
      }
    } finally {
      write.current = undefined;
      setBusy(false);
    }
  }

  const requestError = error !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>;

  return (
    <div className="mb-4 space-y-2">
      <form method="post" className="flex flex-wrap items-center gap-2" onSubmit={event => {
        event.preventDefault();
        if (!mode) void submit('one');
      }}>
        <Input ref={accountInput} value={username} maxLength={128} className="w-full sm:max-w-xs"
          aria-label={t('platform.accountProvisioning.usernameOrEmail')} placeholder={t('accounts.createPlaceholder')}
          disabled={!enabled || busy} onChange={event => { setUsername(event.target.value); setError(undefined); }} />
        <Button type="submit" disabled={!enabled || busy || !username.trim()}>
          {busy && !mode ? t('platform.accountProvisioning.submitting') : t('accounts.create')}
        </Button>
        <Button type="button" ref={importButton} variant="outline" disabled={!enabled || busy}
          onClick={() => { setMode('batch'); setError(undefined); }}>{t('accounts.batchImport')}</Button>
      </form>
      {!mode && requestError}
      <dialog ref={dialog} aria-labelledby="account-provision-title" aria-describedby="account-provision-description"
        aria-busy={locked || undefined} onCancel={event => {
          event.preventDefault();
          dismissDialog();
        }}
        onPointerDown={event => { if (event.target === event.currentTarget) dismissDialog(); }}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto overscroll-contain rounded-xl border border-border bg-card text-foreground shadow-lg backdrop:bg-foreground/25">
        {mode === 'admin' && <div className="space-y-3 p-5">
          <h2 id="account-provision-title" className="font-semibold">{t('accounts.adminConfirmTitle')}</h2>
          <p id="account-provision-description" className="break-words text-sm text-foreground-muted">
            {username.trim()} · {t('accounts.adminWarning')}
          </p>
          {requestError}
          <div className="flex flex-wrap justify-end gap-2">
            <Button data-initial-focus type="button" variant="outline" disabled={busy} onClick={dismissDialog}>{t('common.cancel')}</Button>
            <Button type="button" disabled={busy || !enabled} onClick={() => void submit('one', true)}>
              {busy ? t('platform.accountProvisioning.submitting') : t('platform.accountProvisioning.confirmAdministratorAccountCreation')}
            </Button>
          </div>
        </div>}
        {mode === 'created' && result && <div className="space-y-3 p-5">
          <h2 id="account-provision-title" className="font-semibold">{t('accounts.createdTitle')}</h2>
          <p id="account-provision-description" className="text-sm text-foreground-muted">{t('accounts.createdDescription')}</p>
          <ul>{result.created.map(item => <Credential key={item.username} value={item} includeUsername />)}</ul>
          <div className="flex justify-end">
            <Button data-initial-focus type="button" onClick={dismissDialog}>{t('common.close')}</Button>
          </div>
        </div>}
        {mode === 'batch' && <form method="post" className="space-y-3 p-5" onSubmit={event => {
          event.preventDefault();
          void submit('batch');
        }}>
          <h2 id="account-provision-title" className="font-semibold">{t('accounts.batchTitle')}</h2>
          <p id="account-provision-description" className="text-sm text-foreground-muted">{t('accounts.batchDescription')}</p>
          <textarea data-initial-focus aria-label={t('platform.accountProvisioning.accountList')} rows={8} required value={raw} disabled={locked}
            placeholder={t('accounts.batchPlaceholder')} className="block w-full rounded-md border border-border bg-background p-2 text-sm"
            onChange={event => { setRaw(event.target.value); setResult(undefined); setError(undefined); }} />
          <input ref={fileInput} type="file" accept=".txt,.csv,text/plain,text/csv" hidden disabled={locked} onChange={async event => {
            const element = event.currentTarget;
            const file = element.files?.[0];
            if (!file) return;
            setReading(true);
            setError(undefined);
            try { setRaw(await file.text()); setResult(undefined); }
            catch { setError(new Error(t('platform.accountProvisioning.couldNotReadTheAccountListFile'))); }
            finally {
              element.value = '';
              setReading(false);
            }
          }} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => fileInput.current?.click()}>{t('accounts.batchPickFile')}</Button>
            <Button type="button" variant="outline" size="sm" onClick={downloadTemplate}>{t('accounts.batchDownloadTemplate')}</Button>
          </div>
          {requestError}
          {result && <div className="space-y-3 text-sm">
            <p role="status">{t('accounts.batchResult', { created: result.created.length, skipped: result.skipped.length })}</p>
            {result.created.length > 0 && <>
              <p className="text-foreground-muted">{t('platform.accountProvisioning.shareEachTemporaryPasswordWithItsIntendedUser')}</p>
              <ul className="max-h-60 space-y-2 overflow-auto">
                {result.created.map(item => <Credential key={item.username} value={item} />)}
              </ul>
            </>}
            {result.skipped.length > 0 && <ul className="max-h-40 space-y-1 overflow-auto">
              {result.skipped.map(item => <li key={item.username}>{item.username} · {skipLabels(t)[item.reason]}</li>)}
            </ul>}
          </div>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={locked} onClick={dismissDialog}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={locked || !enabled || !raw.trim()}>
              {busy ? t('platform.accountProvisioning.submitting') : t('accounts.batchSubmit')}
            </Button>
          </div>
        </form>}
      </dialog>
    </div>
  );
}

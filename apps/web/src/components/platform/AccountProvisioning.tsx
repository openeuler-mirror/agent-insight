'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createAccountSettingsClient, type AccountImportResult, type ActivationCredential } from '@/lib/api/account-settings';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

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

function Credential({ value }: { value: ActivationCredential }) {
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
            await navigator.clipboard.writeText(value.initialPassword);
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
  const [mode, setMode] = useState<'one' | 'batch'>();
  const [username, setUsername] = useState('');
  const [raw, setRaw] = useState('');
  const [reading, setReading] = useState(false);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<AccountImportResult>();

  function close() {
    setMode(undefined);
    activity(false);
    setUsername('');
    setRaw('');
    setConfirmAdmin(false);
    setError(undefined);
    setResult(undefined);
  }

  async function submit(acknowledgeAdmin = false) {
    if (!mode || busy || !enabled) return;
    const usernames = mode === 'batch' ? parseAccounts(raw) : [username.trim()].filter(Boolean);
    if (usernames.length === 0 || usernames.length > 200) {
      setError(new Error(t('platform.accountProvisioning.enterBetween1And200Usernames')));
      return;
    }

    setBusy(true);
    setError(undefined);
    try {
      const next = mode === 'batch'
        ? await api.importAccounts(usernames)
        : { created: [await api.createAccount(usernames[0], acknowledgeAdmin)], skipped: [] };
      setResult(next);
      setConfirmAdmin(false);
      changed();
    } catch (failure) {
      if (mode === 'one' && failure instanceof ApiRequestError &&
          failure.status === 409 && failure.details.code.toLowerCase() === 'admin_confirmation_required') {
        setConfirmAdmin(true);
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
    }
  }

  if (!mode) return (
    <div className="mb-4 flex flex-wrap gap-2">
      <Button type="button" disabled={!enabled} onClick={() => { setMode('one'); activity(true); }}>{t('accounts.create')}</Button>
      <Button type="button" variant="outline" disabled={!enabled} onClick={() => { setMode('batch'); activity(true); }}>{t('accounts.batchImport')}</Button>
    </div>
  );

  return (
    <section className="mb-4 space-y-3 rounded-md border border-border p-4">
      <h2 className="font-semibold">{mode === 'one' ? t('accounts.create') : t('accounts.batchTitle')}</h2>
      {result ? (
        <div className="space-y-3 text-sm">
          <p role="status">{t('platform.accountProvisioning.importSummary', { created: result.created.length, skipped: result.skipped.length })}</p>
          {result.created.length > 0 && <>
            <p className="text-foreground-muted">{t('platform.accountProvisioning.shareEachTemporaryPasswordWithItsIntendedUser')}</p>
            <ul className="max-h-80 space-y-2 overflow-auto">
              {result.created.map(item => <Credential key={item.username} value={item} />)}
            </ul>
          </>}
          {result.skipped.length > 0 && <ul className="space-y-1">
            {result.skipped.map(item => <li key={item.username}>{item.username} · {skipLabels(t)[item.reason]}</li>)}
          </ul>}
          <Button type="button" variant="outline" onClick={close}>{t('platform.accountProvisioning.closeResults')}</Button>
        </div>
      ) : (
        <form method="post" className="max-w-xl space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!confirmAdmin) void submit();
        }}>
          {mode === 'one' ? (
            <label className="block space-y-1 text-sm"><span>{t('platform.accountProvisioning.usernameOrEmail')}</span>
              <Input value={username} required maxLength={128} disabled={busy || confirmAdmin} onChange={event => setUsername(event.target.value)} />
            </label>
          ) : <>
            <label className="block space-y-1 text-sm">
              <span>{t('platform.accountProvisioning.accountList')}</span>
              <textarea rows={6} required value={raw} disabled={busy || reading} placeholder={t('platform.accountProvisioning.enterOneAccountPerLineOrSeparateAccounts')}
                className="block w-full rounded-md border border-border bg-background p-2"
                onChange={event => setRaw(event.target.value)} />
            </label>
            <label className="flex flex-wrap items-center gap-2 text-sm">{t('platform.accountProvisioning.importACsvOrTextFile')}<input type="file" accept=".txt,.csv,text/plain,text/csv" disabled={busy || reading} onChange={async event => {
                const element = event.currentTarget;
                const file = element.files?.[0];
                if (!file) return;
                setReading(true);
                setError(undefined);
                try { setRaw(await file.text()); }
                catch { setError(new Error(t('platform.accountProvisioning.couldNotReadTheAccountListFile'))); }
                finally {
                  element.value = '';
                  setReading(false);
                }
              }} />
            </label>
            <Button type="button" variant="outline" size="sm" onClick={downloadTemplate}>{t('platform.accountProvisioning.downloadImportTemplate')}</Button>
          </>}
          {error !== undefined && <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>}
          {confirmAdmin && <p role="status" className="text-sm">{t('platform.accountProvisioning.theDeploymentConfigurationGrantsThisAccountAdministratorPrivileges')}</p>}
          <div className="flex flex-wrap gap-2">
            {confirmAdmin ?
              <Button type="button" disabled={busy || !enabled} onClick={() => void submit(true)}>{t('platform.accountProvisioning.confirmAdministratorAccountCreation')}</Button> :
              <Button type="submit" disabled={busy || reading || !enabled}>{busy ? t('platform.accountProvisioning.submitting') : mode === 'one' ? t('platform.accountProvisioning.createAccount') : t('platform.accountProvisioning.startImport')}</Button>}
            <Button type="button" variant="outline" disabled={busy || reading} onClick={close}>{t('common.cancel')}</Button>
          </div>
        </form>
      )}
    </section>
  );
}

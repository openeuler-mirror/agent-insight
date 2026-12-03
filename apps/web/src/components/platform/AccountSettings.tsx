'use client';

import { useI18n } from '@/i18n/provider';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createAccountSettingsClient, type AccountSummary } from '@/lib/api/account-settings';
import { getSafeLoginReturnTo } from '@/lib/api/login';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

import { AccountProvisioning } from './AccountProvisioning';

const api = createAccountSettingsClient();
type Result<T> = { data: T } | { error: unknown };
const cell = 'whitespace-nowrap px-3 py-2';
const passwordLength = { minLength: 8, maxLength: 128 };

function SettingsTabs({ active }: { active: 'accounts' | 'password' }) {
  const { t } = useI18n();
  return (
    <nav aria-label={t('platform.accountSettings.accountSettings')} className="mb-6 flex gap-4 border-b border-border text-sm">
      {([{ path: 'accounts', label: t('nav.accounts') }, { path: 'password', label: t('nav.changePassword') }] as const).map(({ path, label }) => (
        <Link href={`/config/${path}`} key={path} aria-current={active === path ? 'page' : undefined}
          className="border-b-2 border-transparent px-2 py-2 text-foreground-muted hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary">
          {label}
        </Link>
      ))}
    </nav>
  );
}

function RequestError({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="space-y-2 rounded-md border border-border p-3">
      <p className="break-words text-sm text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.accountSettings.goToSignIn')}</Link>}
    </div>
  );
}

function PasswordForm({ submitLabel, currentRequired, onSubmit, onCancel, onBusyChange }: {
  submitLabel: string;
  currentRequired?: boolean;
  onSubmit: (password: string, currentPassword?: string) => Promise<void>;
  onCancel?: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ details: unknown }>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('new-password') ?? '');
    if (password !== fields.get('confirmation')) {
      setError({ details: new Error(t('platform.accountSettings.thePasswordsDoNotMatch')) });
      return;
    }
    const current = currentRequired ? String(fields.get('current-password') ?? '') : undefined;
    form.reset();
    setBusy(true);
    onBusyChange?.(true);
    setError(undefined);
    try {
      await onSubmit(password, current);
    } catch (failure) {
      setError({ details: failure });
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <form method="post" onSubmit={submit} className="max-w-md space-y-4">
      {currentRequired && (
        <label className="block space-y-1 text-sm">
          <span>{t('changePassword.current')}</span>
          <Input name="current-password" type="password" autoComplete="current-password" required disabled={busy} />
        </label>
      )}
      <label className="block space-y-1 text-sm">
        <span>{t('changePassword.newPassword')}</span>
        <Input name="new-password" type="password" autoComplete="new-password" required disabled={busy} {...passwordLength} />
      </label>
      <p className="text-xs text-foreground-muted">{t('platform.accountSettings.use8128CharactersAndAPasswordDifferent')}</p>
      <label className="block space-y-1 text-sm">
        <span>{t('changePassword.confirm')}</span>
        <Input name="confirmation" type="password" autoComplete="new-password" required disabled={busy} {...passwordLength} />
      </label>
      {error && <RequestError error={error.details} />}
      <div className={onCancel ? 'flex justify-end gap-2' : 'flex gap-2'}>
        {onCancel && <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>{t('common.cancel')}</Button>}
        <Button type="submit" disabled={busy}>{busy ? t('platform.accountProvisioning.submitting') : submitLabel}</Button>
      </div>
    </form>
  );
}

export function PasswordSettings() {
  const { t } = useI18n();
  const router = useRouter();
  const [result, setResult] = useState<Result<'change' | 'setup'>>();

  useEffect(() => {
    const controller = new AbortController();
    api.getPasswordMode(controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, []);

  const mode = result && 'data' in result ? result.data : undefined;

  return <>
    <PageHeader title={mode === 'setup' ? t('changePassword.setupTitle') : t('changePassword.title')}
      description={mode ? t(mode === 'setup' ? 'changePassword.setupDescription' : 'changePassword.description') : undefined} />
    <SettingsTabs active="password" />
    {!result && <p role="status" className="text-sm text-foreground-muted">{t('platform.accountSettings.checkingSignInStatus')}</p>}
    {result && 'error' in result && <RequestError error={result.error} />}
    {mode && <PasswordForm submitLabel={mode === 'setup' ? t('changePassword.setupTitle') : t('platform.accountSettings.saveNewPassword')} currentRequired={mode === 'change'}
      onSubmit={async (password, currentPassword) => {
        await api.changePassword(password, currentPassword);
        router.replace(getSafeLoginReturnTo(new URLSearchParams(window.location.search).get('returnTo')));
        router.refresh();
      }} />}
  </>;
}

function accountDate(value: string | null, localeTag: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(localeTag);
}

type AccountList = { accounts: AccountSummary[]; currentUsername: string };
type AccountAction = { type: 'reset' | 'disable'; username: string };

export function AccountManagement() {
  const { localeTag, t } = useI18n();
  const [result, setResult] = useState<Result<AccountList>>();
  const [revision, setRevision] = useState(0);
  const [action, setAction] = useState<AccountAction>();
  const [success, setSuccess] = useState('');
  const [disableError, setDisableError] = useState<{ details: unknown }>();
  const [actionBusy, setActionBusy] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const actionDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.listAccounts(controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    const dialog = actionDialog.current;
    if (action && dialog && !dialog.open) dialog.showModal();
  }, [action]);

  useEffect(() => {
    if (!actionBusy) return;
    const preventEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && actionDialog.current?.open) event.preventDefault();
    };
    document.addEventListener('keydown', preventEscape, true);
    return () => document.removeEventListener('keydown', preventEscape, true);
  }, [actionBusy]);

  function closeAction() {
    actionDialog.current?.close();
  }

  function refresh(message: string) {
    closeAction();
    setResult(undefined);
    setSuccess(message);
    setRevision(prev => prev + 1);
  }

  async function disable(username: string) {
    if (actionBusy) return;
    setActionBusy(true);
    setDisableError(undefined);
    try {
      await api.disableAccount(username);
      refresh(t('platform.accountSettings.disabled', { username }));
    } catch (error) {
      setDisableError({ details: error });
    } finally {
      setActionBusy(false);
    }
  }

  const accounts = result && 'data' in result ? result.data : undefined;

  return <>
    <PageHeader title={t('nav.accounts')} />
    <SettingsTabs active="accounts" />
    {success && <p role="status" className="mb-3 text-sm text-foreground">{success}</p>}
    {!result && <p role="status" className="text-sm text-foreground-muted">{t('platform.accountSettings.loadingAccounts')}</p>}
    {result && 'error' in result && <RequestError error={result.error} />}
    <AccountProvisioning enabled={!!accounts && !action} activity={setProvisioning} changed={() => setRevision(value => value + 1)} />
    {accounts && !accounts.accounts.length && <p className="text-sm text-foreground-muted">{t('platform.accountSettings.noAccountsYet')}</p>}
    {accounts && accounts.accounts.length > 0 && (
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-background-secondary">
            <tr>{[t('accounts.username'), t('tracePage.filterStatus'), t('accounts.createdAt'), t('platform.accountSettings.passwordLastChanged'), t('tracePage.columnActions')].map(label => <th scope="col" key={label} className={cell}>{label}</th>)}</tr>
          </thead>
          <tbody>
            {accounts.accounts.map(account => <tr key={account.username} className="border-t border-border">
              <th scope="row" className={`${cell} font-medium`}>
                {account.username}{account.isAdmin && <span className="ml-2 text-xs text-foreground-muted">{t('accounts.isAdmin')}</span>}
              </th>
              <td className={cell}>{account.disabled ? t('accounts.disabled') : account.hasPassword ? t('accounts.initialized') : t('accounts.notInitialized')}</td>
              <td className={cell}>{accountDate(account.createdAt, localeTag)}</td>
              <td className={cell}>{accountDate(account.passwordUpdatedAt, localeTag)}</td>
              <td className={`${cell} space-x-2`}>
                <Button type="button" size="sm" variant="outline" disabled={account.disabled || provisioning} onClick={() => {
                  setSuccess('');
                  setAction({ type: 'reset', username: account.username });
                }}>{t('accounts.reset')}</Button>
                <Button type="button" size="sm" variant="outline" className="text-error"
                  disabled={account.disabled || account.username === accounts.currentUsername || provisioning} onClick={() => {
                    setSuccess('');
                    setDisableError(undefined);
                    setAction({ type: 'disable', username: account.username });
                  }}>{t('accounts.disable')}</Button>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
    )}
    <dialog ref={actionDialog} aria-labelledby="account-action-title" aria-describedby="account-action-description"
      aria-busy={actionBusy || undefined} onClose={() => setAction(undefined)}
      onCancel={event => { if (actionBusy) event.preventDefault(); }}
      onPointerDown={event => { if (!actionBusy && event.target === event.currentTarget) closeAction(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-xl border border-border bg-card text-foreground shadow-lg backdrop:bg-foreground/25">
      {action?.type === 'reset' && <div className="space-y-3 p-5">
        <h2 id="account-action-title" className="break-words font-medium">{t('platform.accountSettings.resetPasswordFor', { username: action.username })}</h2>
        <p id="account-action-description" className="text-sm text-foreground-muted">{t('platform.accountSettings.theOldPasswordBecomesInvalidImmediatelyTheUser')}</p>
        <PasswordForm key={action.username} submitLabel={t('platform.accountSettings.confirmReset')} onCancel={closeAction}
          onBusyChange={setActionBusy} onSubmit={async password => {
            await api.resetPassword(action.username, password);
            refresh(t('platform.accountSettings.resetThePasswordFor', { username: action.username }));
          }} />
      </div>}
      {action?.type === 'disable' && <div className="space-y-3 p-5">
        <h2 id="account-action-title" className="break-words font-medium">{t('accounts.disable') + ' '}{action.username}</h2>
        <p id="account-action-description" className="text-sm text-foreground-muted">{t('platform.accountSettings.thisAccountWillNoLongerBeAbleTo')}</p>
        {disableError && <RequestError error={disableError.details} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={actionBusy} onClick={closeAction}>{t('common.cancel')}</Button>
          <Button type="button" variant="destructive" disabled={actionBusy} onClick={() => void disable(action.username)}>{t('platform.accountSettings.confirmDeactivation')}</Button>
        </div>
      </div>}
    </dialog>
  </>;
}

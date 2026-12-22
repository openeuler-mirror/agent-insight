'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PageContainer, PageHeader } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import { createAccountSettingsClient } from '@/lib/api/modules/project-auth/account-settings';
import { getSafeLoginReturnTo } from '@/lib/api/modules/project-auth/login';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';

const api = createAccountSettingsClient();
const passwordRule = 'platform.accountSettings.use8128CharactersAndAPasswordDifferent';
const labelStyle = 'flex items-center gap-2 text-sm font-medium leading-none';

export function PasswordSettings() {
  const { t } = useI18n();
  const router = useRouter();
  const [mode, setMode] = useState<'change' | 'setup'>();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    api.getPasswordMode(controller.signal).then(
      value => { if (!controller.signal.aborted) setMode(value); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    );
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, []);

  const needsSetup = mode === 'setup';
  const title = t(needsSetup ? 'changePassword.setupTitle' : 'changePassword.title');
  const canSubmit = Boolean(mode && newPassword && (needsSetup || currentPassword));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || pending.current) return;
    if (newPassword !== confirmPassword) {
      setError(createUiError('changePassword.mismatch'));
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      setError(createUiError(passwordRule));
      return;
    }
    const destination = getSafeLoginReturnTo(new URLSearchParams(window.location.search).get('returnTo'));
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      await api.changePassword(newPassword, needsSetup ? undefined : currentPassword, controller.signal);
      if (controller.signal.aborted) return;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      router.replace(destination);
      router.refresh();
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      pending.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const errorCode = error instanceof ApiRequestError ? error.details.code : undefined;
  const feedback = error !== undefined && <div className="space-y-2">
    <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>
    {error instanceof ApiRequestError && error.status === 401 && errorCode !== 'CURRENT_PASSWORD_INVALID' &&
      <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.accountSettings.goToSignIn')}</Link>}
  </div>;

  return <>
    <WorkspaceTopBar title={title} />
    <PageContainer>
      <PageHeader title={title} description={mode ? t(needsSetup ? 'changePassword.setupDescription' : 'changePassword.description') : undefined} />
      {mode ? <form method="post" onSubmit={submit} className="max-w-sm space-y-3 rounded-lg border border-border bg-card p-4">
        {!needsSetup && <div className="space-y-1">
          <label htmlFor="current-password" className={labelStyle}>{t('changePassword.current')}</label>
          <Input id="current-password" name="current-password" type="password" autoComplete="current-password" disabled={busy}
            value={currentPassword} onChange={event => { setCurrentPassword(event.target.value); setError(undefined); }} />
        </div>}
        <div className="space-y-1">
          <label htmlFor="new-password" className={labelStyle}>{t('changePassword.newPassword')}</label>
          <Input id="new-password" name="new-password" type="password" autoComplete="new-password" disabled={busy}
            value={newPassword} onChange={event => { setNewPassword(event.target.value); setError(undefined); }} />
          <p className="text-xs text-foreground-muted">{t('changePassword.rule')}</p>
        </div>
        <div className="space-y-1">
          <label htmlFor="confirm-password" className={labelStyle}>{t('changePassword.confirm')}</label>
          <Input id="confirm-password" name="confirmation" type="password" autoComplete="new-password" disabled={busy}
            value={confirmPassword} onChange={event => { setConfirmPassword(event.target.value); setError(undefined); }} />
        </div>
        {feedback}
        <Button type="submit" disabled={busy || !canSubmit} aria-busy={busy || undefined}>{t('changePassword.submit')}</Button>
      </form> : feedback || <p role="status" className="text-sm text-foreground-muted">{t('platform.accountSettings.checkingSignInStatus')}</p>}
    </PageContainer>
  </>;
}

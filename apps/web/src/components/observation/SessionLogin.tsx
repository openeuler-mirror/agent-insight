'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Activity } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createLoginClient, formatLoginError, getSafeLoginReturnTo, idaasCallbackError, loginContinuationHref, type LoginMode } from '@/lib/api/login';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { LanguageSwitch, useI18n } from '@/i18n/provider';

const api = createLoginClient();

function returnTo() {
  return getSafeLoginReturnTo(new URLSearchParams(window.location.search).get('returnTo'));
}

export function SessionLogin({ projectId }: { projectId: string }) {
  const { t: translate } = useI18n();
  const router = useRouter();
  const [mode, setMode] = useState<LoginMode>('project');
  const [selection, setSelection] = useState<'account' | 'project'>();
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [fixtureState, setFixtureState] = useState<string>();
  const [modeError, setModeError] = useState<unknown>();
  const completionStarted = useRef(false);
  const inflight = useRef<AbortController>(null);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams(window.location.search);
    const fixture = query.get('externalFixture');
    if (fixture && /^[A-Za-z0-9_-]{43}$/.test(fixture)) setFixtureState(fixture);
    const callbackError = idaasCallbackError(query);
    if (callbackError) setError(callbackError);
    api.mode(controller.signal).then(
      nextMode => { if (!controller.signal.aborted) setMode(nextMode); },
      failure => {
        if (controller.signal.aborted || (failure instanceof ApiRequestError && failure.status === 404)) return;
        setModeError(failure);
      },
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (completionStarted.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has('externalFixture')) return;
    const organization = mode === 'organization' && selection !== 'project';
    const idaas = mode === 'idaas_oauth' && params.get('idaas') === 'complete' && !params.has('idaasError');
    if (!organization && !idaas) return;

    completionStarted.current = true;
    const controller = new AbortController();
    setBusy(true);
    setError(undefined);
    const completion = organization ? api.organization(controller.signal) : api.completeIdaas(controller.signal);
    completion.then(
      () => {
        if (controller.signal.aborted) return;
        router.replace(returnTo());
        router.refresh();
      },
      failure => {
        if (controller.signal.aborted || (organization && failure instanceof ApiRequestError && failure.status === 401)) return;
        setError(failure);
      },
    ).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [mode, router, selection]);

  useEffect(() => () => inflight.current?.abort(), []);

  async function perform(action: (signal: AbortSignal) => Promise<string | null>) {
    if (busy || inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const destination = await action(controller.signal);
      if (destination && !controller.signal.aborted) {
        router.replace(destination);
        router.refresh();
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      inflight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function submitToken(event: FormEvent) {
    event.preventDefault();
    if (!token.trim()) return;
    void perform(async signal => {
      await api.projectToken(token.trim(), signal);
      setToken('');
      return returnTo();
    });
  }

  function submitPassword(event: FormEvent) {
    event.preventDefault();
    if (!username.trim() || !password) return;
    const credential = password;
    setPassword('');
    void perform(async signal => {
      if (fixtureState && (mode === 'organization' || mode === 'idaas_oauth')) {
        const callback = await api.submitExternalFixture(fixtureState, username.trim(), credential, signal);
        if (!signal.aborted) window.location.assign(callback);
        return null;
      }
      const state = await api.password(username.trim(), credential, signal);
      const destination = returnTo();
      return state === 'password_setup'
        ? '/config/password?' + new URLSearchParams({ returnTo: destination })
        : destination;
    });
  }

  function organizationLogin() {
    void perform(async signal => {
      try {
        await api.organization(signal);
        return returnTo();
      } catch (failure) {
        if (!signal.aborted && failure instanceof ApiRequestError && failure.status === 401) {
          window.location.assign(loginContinuationHref('organization', returnTo()));
          return null;
        }
        throw failure;
      }
    });
  }

  const showProject = mode === 'project' || selection === 'project';
  const externalFixture = !!fixtureState && (mode === 'organization' || mode === 'idaas_oauth');
  const accountLabel = mode === 'standalone' ? translate('observation.session-login.sign-in-with-account') : mode === 'organization' ? translate('observation.session-login.sign-in-with-organization-account') : translate('observation.session-login.sign-in-with-idaas');

  return (
    <main className="flex min-h-screen items-center justify-center bg-background-secondary p-6">
      <section className="w-full max-w-md rounded-lg border border-border bg-card p-8 shadow-sm">
        <div className="mb-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-lg font-semibold"><Activity />Agent Insight</div>
          <LanguageSwitch />
        </div>
        <h1 className="text-xl font-semibold">{showProject ? translate('observation.session-login.connect-to-an-observability-project') : externalFixture ? translate('observation.session-login.fixture-heading') : accountLabel}</h1>
        {mode !== 'project' && <div className="mt-3 flex flex-wrap gap-2" aria-label={translate('observation.session-login.choose-a-sign-in-method')}>
          <Button type="button" size="sm" variant={showProject ? 'outline' : 'default'} aria-pressed={!showProject} disabled={busy}
            onClick={() => { setSelection('account'); setToken(''); setError(undefined); }}>{accountLabel}</Button>
          <Button type="button" size="sm" variant={showProject ? 'default' : 'outline'} aria-pressed={showProject} disabled={busy}
            onClick={() => { setSelection('project'); setPassword(''); setError(undefined); }}>{translate('observation.session-login.project-access-token')}</Button>
        </div>}
        {modeError !== undefined && <p role="status" className="mt-3 break-words text-xs text-foreground-muted">{errorMessage(modeError)}</p>}
        {showProject ? (
          <>
            <p className="mt-2 text-sm leading-6 text-foreground-muted">{translate('observation.session-login.use-a-token-from-your-deployment-administrator-to')}{" "}<span className="font-mono text-foreground">{projectId}</span></p>
            <form method="post" onSubmit={submitToken} className="mt-6 space-y-4">
              <label className="block space-y-2 text-sm font-medium">{translate('observation.session-login.access-token')}
                <Input type="password" autoComplete="off" required value={token} disabled={busy} onChange={event => {
                  setSelection('project');
                  setToken(event.target.value);
                }} placeholder={translate('observation.session-login.paste-a-project-access-token')} />
              </label>
              <Button type="submit" className="w-full" disabled={!token.trim() || busy}>{busy ? translate('observation.session-login.verifying') : translate('observation.session-login.connect-to-project')}</Button>
            </form>
          </>
        ) : mode === 'standalone' || externalFixture ? (
          <form method="post" onSubmit={submitPassword} className="mt-6 space-y-4">
            {externalFixture && <p className="text-sm text-foreground-muted">{translate('observation.session-login.fixture-help')}</p>}
            <label className="block space-y-2 text-sm font-medium">{translate('observation.session-login.username-or-email')}
              <Input type="text" autoComplete="username" required value={username} maxLength={128} disabled={busy}
                onChange={event => setUsername(event.target.value)} />
            </label>
            <label className="block space-y-2 text-sm font-medium">{translate('observation.session-login.password')}
              <Input type="password" autoComplete="current-password" required value={password} maxLength={128} disabled={busy}
                onChange={event => setPassword(event.target.value)} />
            </label>
            <Button type="submit" className="w-full" disabled={busy || !username.trim() || !password}>{busy ? translate('observation.session-login.signing-in') : translate('observation.session-login.sign-in')}</Button>
          </form>
        ) : (
          <Button type="button" className="mt-6 w-full" disabled={busy} onClick={() => {
            if (mode === 'organization') organizationLogin();
            else window.location.assign(loginContinuationHref('idaas', returnTo()));
          }}>{busy ? translate('observation.session-login.confirming-sign-in') : mode === 'organization' ? translate('observation.session-login.continue-with-organization-account') : translate('observation.session-login.continue-with-idaas')}</Button>
        )}
        {error !== undefined && <p role="alert" className="mt-4 break-words rounded-md bg-error-subtle p-3 text-sm text-error">{formatLoginError(error, translate)}</p>}
        <Link href="/trace" className="mt-5 block text-center text-sm text-foreground-secondary hover:text-primary">{translate('observation.session-login.back-to-traces')}</Link>
      </section>
    </main>
  );
}

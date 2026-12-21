'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createLoginClient, formatLoginError, getSafeLoginReturnTo, idaasCallbackError, loginContinuationHref, type LoginMode } from '@/lib/api/modules/project-auth/login';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createUiError } from '@/i18n/client-message';
import { LanguageSwitch, useI18n } from '@/i18n/provider';
import { useTheme } from '@/lib/shared/client/theme-context';

const api = createLoginClient();

function returnTo() {
  return getSafeLoginReturnTo(new URLSearchParams(window.location.search).get('returnTo'));
}

export function SessionLogin() {
  const { t: translate } = useI18n();
  const router = useRouter();
  const { isDark, toggleTheme } = useTheme();
  const [expired, setExpired] = useState(false);
  const [modeReady, setModeReady] = useState(false);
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
    setExpired(query.get('expired') === '1');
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
    ).finally(() => {
      if (!controller.signal.aborted) setModeReady(true);
    });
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
    if (busy || inflight.current) return;
    if (!username.trim() || !password) {
      setError(createUiError(!username.trim() ? 'login.usernamePlaceholder' : 'login.passwordPlaceholder'));
      return;
    }
    const credential = password;
    void perform(async signal => {
      if (fixtureState && (mode === 'organization' || mode === 'idaas_oauth')) {
        const callback = await api.submitExternalFixture(fixtureState, username.trim(), credential, signal);
        if (!signal.aborted) {
          setPassword('');
          window.location.assign(callback);
        }
        return null;
      }
      const state = await api.password(username.trim(), credential, signal);
      if (!signal.aborted) setPassword('');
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

  const standalone = mode === 'standalone';
  const showProject = !standalone && (mode === 'project' || selection === 'project');
  const externalFixture = !!fixtureState && (mode === 'organization' || mode === 'idaas_oauth');
  const accountLabel = mode === 'organization' ? translate('observation.session-login.sign-in-with-organization-account') : translate('observation.session-login.sign-in-with-idaas');

  if (!modeReady) {
    return <main className="login-container">
      <section className="login-box">
        <p role="status" className="text-center text-foreground-muted">{translate('login.checkingLogin')}</p>
      </section>
    </main>;
  }

  const failure = error === undefined ? undefined : formatLoginError(error, translate, mode);
  const passwordForm = <form method="post" onSubmit={submitPassword} noValidate={standalone}
    className={standalone ? 'login-form' : 'mt-4 space-y-3'}>
    {externalFixture && <p className="text-sm text-foreground-muted">{translate('observation.session-login.fixture-help')}</p>}
    <div className={standalone ? 'mb-3.5' : undefined}>
      <label className="login-label" htmlFor="username">{translate('login.usernameLabel')}</label>
      <input id="username" className="login-input disabled:opacity-50"
        type="text" autoComplete="username" required value={username} maxLength={128} disabled={busy}
        placeholder={translate('login.usernamePlaceholder')} aria-invalid={standalone && error !== undefined}
        onChange={event => { setUsername(event.target.value); setError(undefined); }} />
    </div>
    <div className={standalone ? 'mb-3.5' : undefined}>
      <label className="login-label" htmlFor="password">{translate('login.passwordLabel')}</label>
      <input id="password" className="login-input disabled:opacity-50"
        type="password" autoComplete="current-password" required value={password} maxLength={128} disabled={busy}
        placeholder={translate('login.passwordPlaceholder')} aria-invalid={standalone && error !== undefined}
        aria-describedby={standalone ? 'login-password-hint' + (failure ? ' login-password-error' : '') : undefined}
        onChange={event => { setPassword(event.target.value); setError(undefined); }} />
      {standalone && <p id="login-password-hint" className="mt-1.5 text-xs text-foreground-muted">{translate('login.passwordHint')}</p>}
      {standalone && failure && <p id="login-password-error" role="alert"
        className="mt-1.5 break-words rounded-md border border-error-border bg-error-subtle px-2.5 py-1.5 text-[13px] text-error">{failure}</p>}
    </div>
    <button type="submit" className="login-btn disabled:cursor-not-allowed disabled:opacity-60"
      disabled={busy || (!standalone && (!username.trim() || !password))}>{busy
        ? translate('observation.session-login.signing-in')
        : translate(standalone ? 'login.signIn' : 'observation.session-login.sign-in')}</button>
  </form>;

  return (
    <main className="login-container">
      <section className="login-box">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '1.25rem', marginBottom: '2rem' }}>
          <div style={{
            background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))',
            color: 'var(--primary-foreground)',
            fontWeight: 600,
            fontSize: '1.5rem',
            padding: '0.625rem 1rem',
            borderRadius: '0.75rem',
            whiteSpace: 'nowrap',
            boxShadow: '0 8px 16px -4px var(--ring)',
          }}>Agent</div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <h1 style={{ fontSize: '2.25rem', fontWeight: 700, color: 'var(--foreground)', margin: 0, lineHeight: 1, letterSpacing: '-0.025em' }}>Insight</h1>
            <span style={{ fontSize: '0.8125rem', color: 'var(--foreground-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', marginTop: '0.25rem' }}>
              {translate('login.subtitle')}
            </span>
          </div>
        </div>
        {expired && !failure && <p role="status" className="mb-3 text-center text-sm text-foreground-secondary">
          {translate('login.sessionExpired')}
        </p>}
        {standalone ? passwordForm : <div className="login-form">
          <h2 className="text-sm font-semibold">{showProject ? translate('observation.session-login.connect-to-an-observability-project') : externalFixture ? translate('observation.session-login.fixture-heading') : accountLabel}</h2>
          {mode !== 'project' && <div className="mt-3 flex flex-wrap gap-2" aria-label={translate('observation.session-login.choose-a-sign-in-method')}>
            <Button type="button" size="sm" variant={showProject ? 'outline' : 'default'} aria-pressed={!showProject} disabled={busy}
              onClick={() => { setSelection('account'); setToken(''); setError(undefined); }}>{accountLabel}</Button>
            <Button type="button" size="sm" variant={showProject ? 'default' : 'outline'} aria-pressed={showProject} disabled={busy}
              onClick={() => { setSelection('project'); setPassword(''); setError(undefined); }}>{translate('observation.session-login.project-access-token')}</Button>
          </div>}
          {modeError !== undefined && <p role="status" className="mt-3 break-words text-xs text-foreground-muted">{errorMessage(modeError)}</p>}
          {showProject ? (
            <>
              <p className="mt-2 text-sm leading-6 text-foreground-muted">{translate('observation.session-login.use-a-token-from-your-deployment-administrator-to')}</p>
              <form method="post" onSubmit={submitToken} className="mt-4 space-y-3">
                <label className="login-label">{translate('observation.session-login.access-token')}
                  <input className="login-input mt-1 disabled:opacity-50" type="password" autoComplete="off" required value={token} disabled={busy} onChange={event => {
                    setSelection('project');
                    setToken(event.target.value);
                  }} placeholder={translate('observation.session-login.paste-a-project-access-token')} />
                </label>
                <button type="submit" className="login-btn disabled:cursor-not-allowed disabled:opacity-60" disabled={!token.trim() || busy}>{busy ? translate('observation.session-login.verifying') : translate('observation.session-login.connect-to-project')}</button>
              </form>
            </>
          ) : externalFixture ? passwordForm : (
            <button type="button" className="login-btn disabled:opacity-60" disabled={busy} onClick={() => {
              if (mode === 'organization') organizationLogin();
              else window.location.assign(loginContinuationHref('idaas', returnTo()));
            }}>{busy ? translate('observation.session-login.confirming-sign-in') : mode === 'organization' ? translate('observation.session-login.continue-with-organization-account') : translate('observation.session-login.continue-with-idaas')}</button>
          )}
          {failure && <p role="alert" className="mt-3 break-words rounded-md border border-error-border bg-error-subtle px-2.5 py-1.5 text-[13px] text-error">{failure}</p>}
        </div>}
        <div className="mt-3 flex items-center justify-end gap-2">
          <button type="button" className="theme-toggle-btn" title={translate(isDark ? 'theme.switchToLight' : 'theme.switchToDark')}
            aria-label={translate(isDark ? 'theme.switchToLight' : 'theme.switchToDark')} onClick={toggleTheme}>{isDark ? '☀' : '☾'}</button>
          <LanguageSwitch />
        </div>
      </section>
    </main>
  );
}

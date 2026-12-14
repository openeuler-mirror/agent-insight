/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import { getSafeReturnTo, useAuth } from '@/lib/auth/auth-context';
import { useRouter } from 'next/navigation';
import { useState, useEffect, useRef } from 'react';
import { useTheme } from '@/lib/client/theme-context';
import { useLocale } from '@/lib/client/locale-context';
import { apiFetch, getApiUrl } from '@/lib/client/api';

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isCompletingIdaas, setIsCompletingIdaas] = useState(false);
  const [modeTimedOut, setModeTimedOut] = useState(false);
  const idaasCompletionStarted = useRef(false);
  const {
    login, loginMode, loginModeReady, organizationLoginRedirectUrl,
  } = useAuth();
  const router = useRouter();
  const { isDark } = useTheme();
  const { t, locale } = useLocale();

  // 登录方式探测依赖一次 API 请求；隧道刚部署或首屏编译较慢时不能一直停在「检查中」。
  useEffect(() => {
    if (loginModeReady) return;
    const timer = window.setTimeout(() => setModeTimedOut(true), 6000);
    return () => window.clearTimeout(timer);
  }, [loginModeReady]);
  const modeAvailable = loginModeReady || modeTimedOut;

  useEffect(() => {
    if (loginMode !== 'organization' || !organizationLoginRedirectUrl) return;

    let cancelled = false;

    const tryOrgLogin = async () => {
      try {
        const res = await apiFetch('/api/auth/organization', { cache: 'no-store' });

        if (!res.ok) {
          if (!cancelled && (res.status === 401 || res.status === 403)) {
            window.location.href = organizationLoginRedirectUrl;
          }
          return;
        }

        const data = await res.json();
        if (!cancelled && data?.username) {
          login(data.username, data.apiKey);
          // login() 已按 returnTo 回跳；仅在无 returnTo 时维持历史组织集成的落 / 行为。
          if (!getSafeReturnTo()) router.replace('/');
        }
      } catch {
        if (!cancelled) {
          window.location.href = organizationLoginRedirectUrl;
        }
      }
    };

    tryOrgLogin();

    return () => {
      cancelled = true;
    };
  }, [loginMode, organizationLoginRedirectUrl, login, router]);

  useEffect(() => {
    if (!loginModeReady || loginMode !== 'idaas_oauth') return;

    const params = new URLSearchParams(window.location.search);
    const idaasError = params.get('idaasError');
    if (idaasError) {
      if (idaasError === 'region_restricted') {
        setError(t('login.identityRegionRestricted'));
      } else if (idaasError === 'region_check_unavailable') {
        setError(t('login.identityRegionCheckUnavailable'));
      } else {
        setError(t('login.identityLoginFailed'));
      }
      return;
    }
    if (params.get('idaas') !== 'complete') return;

    if (idaasCompletionStarted.current) return;
    idaasCompletionStarted.current = true;
    setIsCompletingIdaas(true);
    apiFetch('/api/auth/idaas-oauth/complete', {
      method: 'POST',
      cache: 'no-store',
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || 'IDaaS login failed');
        login(data.username, data.apiKey, data.displayName);
      })
      .catch(() => {
        setError(t('login.identityLoginFailed'));
      })
      .finally(() => {
        setIsCompletingIdaas(false);
      });
  }, [login, loginMode, loginModeReady, t]);

  const handleIdaasLogin = () => {
    setError('');
    const url = new URL(
      getApiUrl('/api/auth/idaas-oauth/authorize'),
      window.location.origin,
    );
    const returnTo = getSafeReturnTo();
    if (returnTo) url.searchParams.set('returnTo', returnTo);
    window.location.assign(url.toString());
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    
    if (!username.trim()) {
      setError(t('login.emailRequired'));
      return;
    }

    try {
        const res = await apiFetch('/api/auth/apikey', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username.trim(), password })
        });
        
        const data = await res.json();
        
        if (res.ok) {
            login(data.username, data.apiKey, undefined, {
              isAdmin: data.isAdmin,
              passwordChangeRequired: data.passwordChangeRequired,
              passwordInitialized: data.passwordInitialized,
              passwordSetupToken: data.passwordSetupToken,
            });
        } else if (res.status === 429) {
            setError(t('login.tooManyAttempts'));
        } else if (res.status === 401) {
            setError(t('login.invalidCredentials'));
        } else {
            setError(data.error || t('login.loginFailed'));
        }
    } catch (err) {
        console.error(err);
        setError(t('login.networkError'));
    }
  };

  const colors = isDark ? {
    fg: '#fafafa',
    fgSecondary: '#a1a1aa',
    fgMuted: '#71717a',
    primary: '#3b82f6',
    primaryGlow: 'rgba(59, 130, 246, 0.3)',
    error: '#ef4444',
    errorSubtle: 'rgba(239, 68, 68, 0.1)',
    errorBorder: 'rgba(239, 68, 68, 0.2)',
  } : {
    fg: '#18181b',
    fgSecondary: '#52525b',
    fgMuted: '#a1a1aa',
    primary: '#2563eb',
    primaryGlow: 'rgba(29, 78, 216, 0.3)',
    error: '#dc2626',
    errorSubtle: 'rgba(185, 28, 28, 0.08)',
    errorBorder: 'rgba(185, 28, 28, 0.18)',
  };

  if (!modeAvailable || isCompletingIdaas || loginMode === 'organization') {
    return (
      <div className="login-container">
        <div className="login-box">
          <p style={{ color: colors.fgMuted, textAlign: 'center' }}>
            {loginMode === 'organization' ? t('login.redirecting') : t('login.checkingLogin')}
          </p>
        </div>
      </div>
    );
  }

  if (loginMode === 'invalid') {
    return (
      <div className="login-container">
        <div className="login-box">
          <p style={{ color: colors.error, textAlign: 'center' }}>{t('login.configurationError')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="login-container">
      <div className="login-box">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '1.25rem', marginBottom: '2rem' }}>
             <div style={{
                background: `linear-gradient(135deg, ${colors.primary}, #7c3aed)`,
                color: 'white',
                fontWeight: 600,
                fontSize: '1.5rem',
                padding: '0.625rem 1rem',
                borderRadius: '0.75rem',
                whiteSpace: 'nowrap',
                boxShadow: `0 8px 16px -4px ${colors.primaryGlow}`
            }}>
                Agent
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
                <h1 style={{ fontSize: '2.25rem', fontWeight: 700, color: colors.fg, margin: 0, lineHeight: 1, letterSpacing: '-0.025em' }}>Insight</h1>
                <span style={{ fontSize: '0.8125rem', color: colors.fgMuted, letterSpacing: '0.04em', textTransform: 'uppercase', marginTop: '0.25rem' }}>{t('login.subtitle')}</span>
            </div>
        </div>

        {modeTimedOut && !loginModeReady && (
          <div style={{
            color: colors.fgMuted,
            fontSize: '0.75rem',
            marginBottom: '0.875rem',
            padding: '0.5rem 0.625rem',
            background: 'rgba(113, 113, 122, 0.08)',
            borderRadius: '0.375rem',
            border: '1px solid rgba(113, 113, 122, 0.2)',
          }}>
            {t('login.modeTimeoutNotice')}
          </div>
        )}

        {loginMode === 'idaas_oauth' ? (
          <div className="login-form">
            {error && (
              <div style={{
                color: colors.error,
                fontSize: '0.8125rem',
                marginBottom: '0.875rem',
                padding: '0.375rem 0.625rem',
                background: colors.errorSubtle,
                borderRadius: '0.375rem',
                border: `1px solid ${colors.errorBorder}`,
              }}>
                ⚠️ {error}
              </div>
            )}
            <button
              className="login-btn"
              type="button"
              onClick={handleIdaasLogin}
              disabled={isCompletingIdaas}
            >
              {t('login.identitySignIn')}
            </button>
          </div>
        ) : (
          <form className="login-form" onSubmit={handleLogin} noValidate>
          <div style={{ marginBottom: '0.875rem' }}>
            <label className="login-label" htmlFor="username">
              {t('login.usernameLabel')}
            </label>
            <input
              className="login-input"
              id="username"
              type="text"
              autoComplete="username"
              placeholder={locale === 'zh' ? '请输入用户名或邮箱' : 'Enter your username or email'}
              value={username}
              onChange={(e) => { setUsername(e.target.value); setError(''); }}
              style={error ? { borderColor: colors.error } : {}}
            />
          </div>
          <div style={{ marginBottom: '0.875rem' }}>
            <label className="login-label" htmlFor="password">
              {t('login.passwordLabel')}
            </label>
            <input
              className="login-input"
              id="password"
              type="password"
              autoComplete="current-password"
              placeholder={t('login.passwordPlaceholder')}
              value={password}
              onChange={(e) => { setPassword(e.target.value); setError(''); }}
              style={error ? { borderColor: colors.error } : {}}
            />
            <div style={{ color: colors.fgMuted, fontSize: '0.75rem', marginTop: '0.375rem' }}>
              {t('login.passwordHint')}
            </div>
            {error && (
              <div style={{
                color: colors.error,
                fontSize: '0.8125rem',
                marginTop: '0.375rem',
                padding: '0.375rem 0.625rem',
                background: colors.errorSubtle,
                borderRadius: '0.375rem',
                border: `1px solid ${colors.errorBorder}`
              }}>
                ⚠️ {error}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <button
              className="login-btn"
              type="submit"
            >
              {t('login.signIn')}
            </button>
          </div>
          </form>
        )}
      </div>
    </div>
  );
}

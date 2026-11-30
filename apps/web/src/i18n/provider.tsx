'use client';

import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  createTranslator, LEGACY_LOCALE_PREFERENCE, LOCALE_PREFERENCE, localeTag, parseLocale, type Locale, type Translate,
} from './messages';

interface I18nContext {
  locale: Locale;
  localeTag: string;
  setLocale: (locale: Locale) => void;
  t: Translate;
}

const I18n = createContext<I18nContext | null>(null);

export function I18nProvider({ children, cookieLocale }: { children: ReactNode; cookieLocale?: Locale }) {
  const router = useRouter();
  const [locale, setLocaleState] = useState<Locale>(cookieLocale ?? 'zh');
  const setLocale = useCallback((value: Locale) => {
    setLocaleState(value);
    document.documentElement.lang = localeTag(value);
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = LOCALE_PREFERENCE + '=' + value + '; Path=/; Max-Age=31536000; SameSite=Lax' + secure;
    try {
      localStorage.setItem(LOCALE_PREFERENCE, value);
      localStorage.removeItem(LEGACY_LOCALE_PREFERENCE);
    } catch {
      // The request cookie still preserves the preference when browser storage is restricted.
    }
    router.refresh();
  }, [router]);

  useEffect(() => {
    if (cookieLocale) return;
    let saved: Locale | undefined;
    try {
      saved = parseLocale(localStorage.getItem(LOCALE_PREFERENCE)) ?? parseLocale(localStorage.getItem(LEGACY_LOCALE_PREFERENCE));
    } catch {
      return;
    }
    if (saved) setLocale(saved);
  }, [cookieLocale, setLocale]);

  const value = useMemo(() => ({ locale, localeTag: localeTag(locale), setLocale, t: createTranslator(locale) }), [locale, setLocale]);
  return <I18n.Provider value={value}>{children}</I18n.Provider>;
}

export function useI18n() {
  const context = useContext(I18n);
  if (!context) throw new Error('useI18n requires I18nProvider');
  return context;
}

export function LanguageSwitch() {
  const { locale, setLocale, t } = useI18n();
  return <select value={locale} aria-label={t('web.aria.changeLanguage')} onChange={event => {
    const next = parseLocale(event.target.value);
    if (next) setLocale(next);
  }} className="rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground">
    <option value="zh" lang="zh-CN">{t('web.language.chinese')}</option>
    <option value="en" lang="en">{t('web.language.english')}</option>
  </select>;
}

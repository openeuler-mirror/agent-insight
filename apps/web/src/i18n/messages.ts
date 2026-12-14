import zh from './zh.json';
import en from './en.json';

export type Locale = 'zh' | 'en';
export type TranslationValues = Readonly<Record<string, string | number | bigint | null | undefined>>;
export type Translate = (key: string, values?: TranslationValues) => string;

export const LOCALE_PREFERENCE = 'agent-insight-locale';
export const LEGACY_LOCALE_PREFERENCE = 'skill-insight-locale';

const dictionaries: Record<Locale, Readonly<Record<string, string>>> = { zh, en };

export function parseLocale(value: unknown): Locale | undefined {
  return value === 'zh' || value === 'en' ? value : undefined;
}

export function resolveLocale(...preferences: unknown[]): Locale {
  for (const value of preferences) {
    const locale = parseLocale(value);
    if (locale) return locale;
  }
  return 'zh';
}

export function localeTag(locale: Locale): 'zh-CN' | 'en' {
  return locale === 'zh' ? 'zh-CN' : 'en';
}

export function createTranslator(locale: Locale): Translate {
  return (key, values) => {
    const dictionary = dictionaries[locale];
    const template = Object.hasOwn(dictionary, key) ? dictionary[key] : Object.hasOwn(zh, key) ? dictionaries.zh[key] : key;
    return values === undefined ? template : template.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
      values[name] == null ? match : String(values[name]));
  };
}

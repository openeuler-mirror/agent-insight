import { cookies } from 'next/headers';
import { createTranslator, LOCALE_PREFERENCE, localeTag, parseLocale, resolveLocale } from './messages';

export async function getServerI18n() {
  const cookieLocale = parseLocale((await cookies()).get(LOCALE_PREFERENCE)?.value);
  const locale = resolveLocale(cookieLocale);
  return { cookieLocale, locale, localeTag: localeTag(locale), t: createTranslator(locale) };
}

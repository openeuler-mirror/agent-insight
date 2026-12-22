import type { Metadata } from 'next';
import './globals.css';
import { I18nProvider } from '@/i18n/provider';
import { getServerI18n } from '@/i18n/server';
import { ThemeProvider } from '@/lib/shared/client/theme-context';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerI18n();
  return {
    title: 'Agent Insight',
    description: t('app.subtitle'),
    icons: { icon: { url: '/brand/favicon.svg', type: 'image/svg+xml', sizes: 'any' } },
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { cookieLocale, localeTag } = await getServerI18n();
  return <html lang={localeTag} suppressHydrationWarning><body>
    <I18nProvider cookieLocale={cookieLocale}><ThemeProvider>{children}</ThemeProvider></I18nProvider>
  </body></html>;
}

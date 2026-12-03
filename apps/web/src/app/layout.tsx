import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import type { Metadata } from 'next';
import './globals.css';
import { WorkspaceShell } from '@/components/shell/WorkspaceShell';
import { I18nProvider } from '@/i18n/provider';
import { getServerI18n } from '@/i18n/server';
import { ThemeProvider } from '@/lib/client/theme-context';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerI18n();
  return { title: 'Agent Insight', description: t('app.subtitle') };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { cookieLocale, localeTag } = await getServerI18n();
  return <html lang={localeTag} suppressHydrationWarning><body>
    <I18nProvider cookieLocale={cookieLocale}><ThemeProvider><WorkspaceShell projectId={getDeploymentProjectId()}>{children}</WorkspaceShell></ThemeProvider></I18nProvider>
  </body></html>;
}

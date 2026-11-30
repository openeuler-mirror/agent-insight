import { getServerI18n } from '@/i18n/server';
import { FeaturePreviewPage } from '@/components/shell/FeaturePreviewPage';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.security') + ' · Agent Insight' };
}

export default async function Page() {
  const { t } = await getServerI18n();
  return <FeaturePreviewPage active="/security" title={t('web.pages.security')} description={t('web.pages.securityHelp')} />;
}

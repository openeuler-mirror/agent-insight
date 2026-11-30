import { getServerI18n } from '@/i18n/server';
import { FeaturePreviewPage } from '@/components/shell/FeaturePreviewPage';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.optimizationApi') + ' · Agent Insight' };
}

export default async function Page() {
  const { t } = await getServerI18n();
  return <FeaturePreviewPage active="/optapi" title={t('web.pages.optimizationApi')} description={t('web.pages.optimizationApiHelp')} />;
}

import { getServerI18n } from '@/i18n/server';
import { FeaturePreviewPage } from '@/components/shared/layout/FeaturePreviewPage';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.channelHealth') + ' · Agent Insight' };
}


export default function AccessHealthPage() {
  return <FeaturePreviewPage feature="health" />;
}

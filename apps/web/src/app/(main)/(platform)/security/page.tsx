import { FeaturePreviewPage } from '@/components/shared/layout/FeaturePreviewPage';
import { getServerI18n } from '@/i18n/server';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('nav.security') + ' · Agent Insight' };
}

export default function SecurityPage() {
  return <FeaturePreviewPage feature="security" />;
}

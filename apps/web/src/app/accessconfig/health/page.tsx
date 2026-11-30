import { getServerI18n } from '@/i18n/server';
import { AccessFeaturePreview } from '@/components/platform/AccessConfigShell';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.channelHealth') + ' · Agent Insight' };
}

const capabilities = ['web.pages.connectivityProbes', 'web.pages.latencyFailures', 'web.pages.availabilityHistory'];

export default async function AccessHealthPage() {
  const { t } = await getServerI18n();
  return <AccessFeaturePreview title={t('web.pages.channelHealth')} capabilities={capabilities.map(key => t(key))} />;
}

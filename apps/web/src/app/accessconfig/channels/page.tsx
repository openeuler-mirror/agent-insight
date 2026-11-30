import { getServerI18n } from '@/i18n/server';
import { AccessFeaturePreview } from '@/components/platform/AccessConfigShell';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.channels') + ' · Agent Insight' };
}

const capabilities = ['web.pages.dingtalkWecom', 'web.pages.slackCustom', 'web.pages.genericApi'];

export default async function AccessChannelsPage() {
  const { t } = await getServerI18n();
  return <AccessFeaturePreview title={t('web.pages.channels')} capabilities={capabilities.map(key => t(key))} />;
}

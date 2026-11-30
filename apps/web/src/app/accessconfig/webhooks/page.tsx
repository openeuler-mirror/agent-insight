import { getServerI18n } from '@/i18n/server';
import { AccessFeaturePreview } from '@/components/platform/AccessConfigShell';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Webhook · Agent Insight' };

const capabilities = ['web.pages.verifySignatures', 'web.pages.routingRules', 'web.pages.retriesLimits'];

export default async function AccessWebhooksPage() {
  const { t } = await getServerI18n();
  return <AccessFeaturePreview title="Webhook" capabilities={capabilities.map(key => t(key))} />;
}

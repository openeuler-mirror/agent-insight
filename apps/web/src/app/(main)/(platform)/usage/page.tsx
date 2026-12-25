import { getServerI18n } from '@/i18n/server';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { UsageAccessGate } from '@/components/modules/platform/UsageAccessGate';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.usage') + ' · Agent Insight' };
}

export default async function UsagePage() {
  const { t } = await getServerI18n();
  return <main className="flex min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={t('nav.usageAnalytics')} />
    <UsageAccessGate />
  </main>;
}

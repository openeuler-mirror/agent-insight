import { getServerI18n } from '@/i18n/server';
import { ClientInventory } from '@/components/platform/ClientInventory';
import { AccessConfigShell } from '@/components/platform/AccessConfigShell';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.clients') + ' · Agent Insight' };
}

export default async function ClientsPage() {
  const { t } = await getServerI18n();
  return <AccessConfigShell title={t('nav.accessClient')}><ClientInventory /></AccessConfigShell>;
}

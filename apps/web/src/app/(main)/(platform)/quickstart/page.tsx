import { getServerI18n } from '@/i18n/server';
import { QuickstartGuide } from '@/components/modules/platform/QuickstartGuide';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.quickstart') + ' · Agent Insight' };
}

export default function QuickstartPage() {
  return <main className="flex min-w-0 flex-1 flex-col"><QuickstartGuide /></main>;
}

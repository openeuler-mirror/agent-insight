import { getServerI18n } from '@/i18n/server';
import { CodingDemo } from '@/components/modules/platform/CodingDemo';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('platform.codingDemo.title') + ' · Agent Insight' };
}

export default function CodingDemoPage() {
  return <CodingDemo />;
}

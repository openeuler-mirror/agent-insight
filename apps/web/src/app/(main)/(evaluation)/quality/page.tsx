import { QualityInsights } from '@/components/modules/evaluation/QualityInsights';
import { getServerI18n } from '@/i18n/server';
import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.quality') + ' · Agent Insight' };
}

export default function QualityPage() {
  return <main className="flex min-w-0 flex-1 flex-col">
    <QualityInsights projectId={getDeploymentProjectId()} />
  </main>;
}

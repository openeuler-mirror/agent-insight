import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { DatasetGeneration } from '@/components/modules/evaluation/DatasetGeneration';
import { PageContainer } from '@/components/shared/layout/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.generateDataset') + ' · Agent Insight' };
}

export default async function DatasetGenerationPage({ searchParams }: { searchParams: Promise<{ datasetId?: string }> }) {
  const { datasetId } = await searchParams;
  const projectId = getDeploymentProjectId();
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <main className="min-w-0 flex-1"><PageContainer><DatasetGeneration projectId={projectId} initialId={datasetId} /></PageContainer></main>
  </div>;
}

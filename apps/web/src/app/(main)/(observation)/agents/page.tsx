import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { AgentOverview } from '@/components/modules/observation/AgentOverview';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.agents') + ' · Agent Insight' };
}

export default async function AgentsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const projectId = getDeploymentProjectId();
  return <main className="min-w-0 flex-1"><AgentOverview projectId={projectId} search={await searchParams} /></main>;
}

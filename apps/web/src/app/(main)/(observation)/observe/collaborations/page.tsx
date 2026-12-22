import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { CollaborationExplorer } from '@/components/modules/observation/CollaborationExplorer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.collaborations') + ' · Agent Insight' };
}

export default async function CollaborationsPage({ searchParams }: { searchParams: Promise<{ traceId?: string }> }) {
  const projectId = getDeploymentProjectId();
  const { traceId } = await searchParams;
  const nativeTraceId = typeof traceId === 'string' && traceId ? traceId : undefined;
  return <CollaborationExplorer key={JSON.stringify([projectId, nativeTraceId])} projectId={projectId} nativeTraceId={nativeTraceId} />;
}

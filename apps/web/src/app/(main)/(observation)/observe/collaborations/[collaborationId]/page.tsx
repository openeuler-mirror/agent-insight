import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { CollaborationExplorer } from '@/components/modules/observation/CollaborationExplorer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.collaborationDetail') + ' · Agent Insight' };
}

export default async function CollaborationPage({ params }: { params: Promise<{ collaborationId: string }> }) {
  const { collaborationId } = await params;
  const projectId = getDeploymentProjectId();
  return <CollaborationExplorer key={JSON.stringify([projectId, collaborationId])} projectId={projectId} collaborationId={collaborationId} />;
}

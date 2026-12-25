import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { WebSearchSettings } from '@/components/modules/platform/WebSearchSettings';

export default function WebSearchConfigPage() {
  return <WebSearchSettings projectId={getDeploymentProjectId()} />;
}

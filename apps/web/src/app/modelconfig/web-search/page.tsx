import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { WebSearchSettings } from '@/components/platform/WebSearchSettings';

export default function WebSearchConfigPage() {
  return <WebSearchSettings projectId={getDeploymentProjectId()} />;
}

import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { ModelRegistry } from '@/components/platform/ModelConfiguration';

export default function ModelRegistryPage() {
  return <ModelRegistry projectId={getDeploymentProjectId()} />;
}

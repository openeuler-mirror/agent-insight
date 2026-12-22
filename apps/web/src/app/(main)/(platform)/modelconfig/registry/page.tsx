import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { ModelRegistry } from '@/components/modules/platform/ModelConfiguration';

export default function ModelRegistryPage() {
  return <ModelRegistry projectId={getDeploymentProjectId()} />;
}

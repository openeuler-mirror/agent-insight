import { ModelRegistry } from '@/components/platform/ModelConfiguration';

export default function ModelRegistryPage() {
  return <ModelRegistry projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} />;
}

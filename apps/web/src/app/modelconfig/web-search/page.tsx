import { WebSearchSettings } from '@/components/platform/ModelConfiguration';

export default function WebSearchConfigPage() {
  return <WebSearchSettings projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} />;
}

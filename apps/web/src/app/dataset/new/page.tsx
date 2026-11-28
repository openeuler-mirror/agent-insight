import { DatasetWorkspace } from '@/components/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default function NewDatasetPage() {
  return <DatasetWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} mode="create" />;
}

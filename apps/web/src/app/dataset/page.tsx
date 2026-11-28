import { DatasetWorkspace } from '@/components/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default function DatasetPage() {
  return <DatasetWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} />;
}

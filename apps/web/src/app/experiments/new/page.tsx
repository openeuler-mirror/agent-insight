import { ExperimentWorkspace } from '@/components/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default async function ExperimentNewPage({ searchParams }: {
  searchParams: Promise<{ datasetId?: string; revision?: string }>;
}) {
  const { datasetId, revision } = await searchParams;
  const initialDataset = typeof datasetId === 'string' && datasetId.trim()
    ? { id: datasetId, revision: typeof revision === 'string' ? revision : undefined }
    : undefined;
  return <ExperimentWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} mode="new" initialDataset={initialDataset} />;
}

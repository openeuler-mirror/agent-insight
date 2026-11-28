import { DatasetWorkspace } from '@/components/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default async function DatasetDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ revision?: string | string[] }>;
}) {
  const [{ id }, { revision }] = await Promise.all([params, searchParams]);
  return <DatasetWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} mode="detail" id={id}
    revision={typeof revision === 'string' ? revision : undefined} />;
}

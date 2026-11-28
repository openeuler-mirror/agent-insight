import { ExperimentWorkspace } from '@/components/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default async function ExperimentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExperimentWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} mode="detail" id={id} />;
}

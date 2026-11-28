import { ExperimentWorkspace } from '@/components/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default function ExperimentsPage() {
  return <ExperimentWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} mode="list" />;
}

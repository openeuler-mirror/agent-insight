import { TraceWorkspace } from '@/components/observation/TraceWorkspace';

export const dynamic = 'force-dynamic';

export default function TracePage() {
  return <TraceWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} />;
}

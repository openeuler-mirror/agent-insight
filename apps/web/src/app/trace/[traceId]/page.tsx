import { TraceWorkspace } from '@/components/observation/TraceWorkspace';

export const dynamic = 'force-dynamic';

export default async function TraceDetailPage({ params }: { params: Promise<{ traceId: string }> }) {
  const { traceId } = await params;
  return <TraceWorkspace projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} initialTraceId={traceId} />;
}

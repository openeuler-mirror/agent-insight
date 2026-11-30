import { TraceWorkspace } from '@/components/observation/TraceWorkspace';

export const dynamic = 'force-dynamic';

export default async function TraceDetailPage({ params, searchParams }: {
  params: Promise<{ traceId: string }>;
  searchParams: Promise<{ spanId?: string }>;
}) {
  const { traceId } = await params;
  const { spanId } = await searchParams;
  return <TraceWorkspace key={traceId} projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} initialTraceId={traceId}
    initialSpanId={typeof spanId === 'string' && /^[0-9a-f]{16}$/.test(spanId) ? spanId : undefined} />;
}

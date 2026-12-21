import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { TraceWorkspace } from '@/components/modules/observation/TraceWorkspace';
import { readTracePageFilters } from '@/lib/api/modules/observation/trace-operations';
import { resolveInferenceAnalysisOrigin } from '@/lib/modules/observation/trace-inference';

export const dynamic = 'force-dynamic';

export default async function TraceDetailPage({ params, searchParams }: {
  params: Promise<{ traceId: string }>;
  searchParams: Promise<{ spanId?: string; returnFilters?: string; workflowTaskId?: string }>;
}) {
  const { traceId } = await params;
  const { spanId, returnFilters, workflowTaskId } = await searchParams;
  const supplied = new URLSearchParams(typeof returnFilters === 'string' ? returnFilters : '');
  const filters = new URLSearchParams(Object.entries(readTracePageFilters(supplied)));
  return <TraceWorkspace key={traceId} projectId={getDeploymentProjectId()} initialTraceId={traceId}
    inferenceOrigin={resolveInferenceAnalysisOrigin(process.env.AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN)}
    returnHref={filters.size ? `/trace?${filters}` : '/trace'}
    workflowTaskId={typeof workflowTaskId === 'string' && workflowTaskId.startsWith('dify:') ? workflowTaskId : undefined}
    initialSpanId={typeof spanId === 'string' && /^[0-9a-f]{16}$/.test(spanId) ? spanId : undefined} />;
}

import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { TraceSearch } from '@/components/modules/observation/TraceSearch';
import { TraceLegacyLink } from '@/components/modules/observation/TraceLegacyLink';

export const dynamic = 'force-dynamic';

export default async function TracePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) query.set(key, first);
  }
  const projectId = getDeploymentProjectId();
  const legacyLink = query.get('executionId')?.trim() || query.get('taskId')?.trim();
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col">
    {legacyLink ? <TraceLegacyLink projectId={projectId} queryString={query.toString()} /> : <TraceSearch projectId={projectId} />}
  </main>;
}

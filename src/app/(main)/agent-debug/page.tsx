import { AgentDebugWorkspace } from './AgentDebugWorkspace';
import { AgentDebugOverview } from './AgentDebugOverview';

export default async function AgentDebugPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const hasSelection = ['runId', 'executionId', 'taskId', 'agent'].some(key => Boolean(params[key]));
  if (hasSelection) return <AgentDebugWorkspace />;
  return <AgentDebugOverview />;
}

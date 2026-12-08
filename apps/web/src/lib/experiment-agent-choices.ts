import type { BenchmarkTarget } from './api/benchmark';
import type { ExperimentAgent } from './api/evaluation-requests';

const agentLabels: Readonly<Record<string, string>> = {
  opencode: 'OpenCode', xiaoo: 'xiaoO', jiuwenswarm: 'JiuwenSwarm', 'jiuwenswarm-enterprise': 'JiuwenSwarm Enterprise',
};

interface AgentChoice {
  id: string;
  label: string;
  count: number;
  status: 'executable' | 'historyOnly' | 'unavailable' | 'checking';
  disabled: boolean;
}

export function experimentAgentChoices(
  agents: readonly ExperimentAgent[] | undefined, requiresDatasetExecution: boolean, targets?: readonly BenchmarkTarget[],
): AgentChoice[] {
  const candidates = new Map((agents ?? []).map(agent => [agent.name, agent]));
  const eligibleDevices = new Map<string, Set<string>>();
  for (const target of targets ?? []) {
    for (const id of target.agents) {
      const devices = eligibleDevices.get(id) ?? new Set<string>();
      if (target.ready || target.canPrepare) devices.add(target.clientId);
      eligibleDevices.set(id, devices);
    }
  }
  const ids = new Set(requiresDatasetExecution ? [...candidates.keys(), ...eligibleDevices.keys()] : candidates.keys());
  return [...ids].sort((a, b) => a.localeCompare(b)).map(id => {
    const agent = candidates.get(id);
    const ordinaryCount = new Set(agent?.targets.map(target => target.clientId)).size;
    const count = requiresDatasetExecution ? eligibleDevices.get(id)?.size ?? 0 : ordinaryCount;
    const disabled = requiresDatasetExecution && !count;
    const status = count ? 'executable' : !requiresDatasetExecution ? 'historyOnly' : !targets ? 'checking'
      : ordinaryCount || eligibleDevices.has(id) ? 'unavailable' : 'historyOnly';
    return { id, label: agent?.label || agentLabels[id] || id, count, disabled, status };
  });
}

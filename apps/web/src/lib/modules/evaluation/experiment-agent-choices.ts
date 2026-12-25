import type { BenchmarkTarget } from '../../api/modules/evaluation/benchmark';
import type { DeviceSelection, ExperimentAgent } from '../../api/modules/evaluation/evaluation-requests';
import { experimentAgentKey, experimentAgentName, experimentHarness,
  experimentTraceScope, type ExperimentTraceAgent } from '../../../../../../packages/core/evaluation/interfaces/experiment-agent-identity';
import { isEnterpriseEvaluationAgent } from '../../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { isMountedHarborAgent } from '../../../../../../packages/core/evaluation/interfaces/harbor-benchmark';
import { isReliabilitySupportedAgent } from './harbor-reliability';

export { experimentAgentKey, experimentHarness };
export type { ExperimentTraceAgent };

export function skillBenchmarkTargets(targets: readonly BenchmarkTarget[], requireGroups = false) {
  return targets.filter(target => target.supportsAgentSkill && (!requireGroups || target.supportsSkillGroups))
    .map(target => ({ ...target, agents: target.agents.filter(name => isMountedHarborAgent(target.platform, name)) }))
    .filter(target => target.agents.length > 0);
}

export function isOpenCodeRuntime(agent: string, harness?: string) {
  return experimentHarness(harness) === 'opencode' && agent === 'opencode';
}

export function experimentTraceFilters(agent: ExperimentTraceAgent) {
  if (!agent.agentName) return {};
  const { names, harnesses } = experimentTraceScope(agent);
  return harnesses ? { agentNames: names, agentHarnesses: harnesses } : { agentName: agent.agentName };
}

export function experimentCandidateHarness(agent: ExperimentAgent) {
  return experimentHarness(agent.platform ?? agent.targets[0]?.platform ?? agent.frameworks[0]);
}

export function isEnterpriseExperimentTarget(target: Pick<DeviceSelection, 'agent' | 'platform'>) {
  return experimentHarness(target.platform) === 'openjiuwen' && isEnterpriseEvaluationAgent(target.agent);
}

export function experimentRunModes(agent: string, harness: string | undefined, mode: string, benchmark: boolean) {
  if (benchmark || mode !== 'execute_then_score' || !agent || experimentHarness(harness) !== 'openjiuwen') return;
  return isEnterpriseEvaluationAgent(agent) ? 'team' : 'single';
}

export function benchmarkAgentDisplayName(target: DeviceSelection & { agentLabel?: string }, agents: readonly ExperimentAgent[], enterpriseFallback: string) {
  if (target.agentLabel) return target.agentLabel;
  if (!isEnterpriseExperimentTarget(target)) return target.agent;
  const label = agents.find(candidate => candidate.name === target.agent &&
    candidate.targets.some(device => device.clientId === target.clientId && device.platform === target.platform &&
      device.agent === target.agent))?.label?.trim();
  return label && !isEnterpriseEvaluationAgent(label) ? label : enterpriseFallback;
}

interface AgentChoice {
  id: string;
  name: string;
  harness: string;
  label: string;
  traceAgentName?: string;
  count: number;
  traces?: number;
  status: 'executable' | 'historyOnly' | 'unavailable' | 'checking';
  disabled: boolean;
}

export function experimentAgentChoices(
  agents: readonly ExperimentAgent[] | undefined, requiresDatasetExecution: boolean, targets?: readonly BenchmarkTarget[],
  { harbor = false, reliabilityOnly = false }: { harbor?: boolean; reliabilityOnly?: boolean } = {},
): AgentChoice[] {
  const candidates = new Map((agents ?? []).filter(agent => !harbor ||
    !isOpenCodeRuntime(agent.name, experimentCandidateHarness(agent)))
    .map(agent => [experimentAgentKey(experimentCandidateHarness(agent), agent.name), agent]));
  const eligibleDevices = new Map<string, { name: string; harness: string; devices: Set<string> }>();
  for (const target of targets ?? []) {
    const harness = experimentHarness(target.platform);
    for (const agent of target.agents) {
      if (harbor && isOpenCodeRuntime(agent, harness)) continue;
      if (reliabilityOnly && !isReliabilitySupportedAgent(target.platform, agent)) continue;
      const name = experimentAgentName(harness, agent);
      const key = experimentAgentKey(harness, name);
      const eligible = eligibleDevices.get(key) ?? { name, harness, devices: new Set<string>() };
      if (target.ready || target.canPrepare) eligible.devices.add(target.clientId);
      eligibleDevices.set(key, eligible);
    }
  }
  const ids = new Set(requiresDatasetExecution ? [...candidates.keys(), ...eligibleDevices.keys()] : candidates.keys());
  return [...ids].map(id => {
    const agent = candidates.get(id);
    const eligible = eligibleDevices.get(id);
    const harness = agent ? experimentCandidateHarness(agent) : eligible!.harness;
    const name = agent ? experimentAgentName(harness, agent.name) : eligible!.name;
    const ordinaryCount = new Set(agent?.targets.filter(target => target.supportsGenericTrace).map(target => target.clientId)).size;
    const count = requiresDatasetExecution ? eligible?.devices.size ?? 0 : ordinaryCount;
    const hasHistory = agent?.hasHistory ?? (agent !== undefined && !agent.executable);
    const status = count ? 'executable' : requiresDatasetExecution && !targets ? 'checking'
      : hasHistory ? 'historyOnly' : 'unavailable';
    return { id, name, harness, label: agent?.label || name, traceAgentName: agent?.traceAgentName, count, traces: agent?.traces, status,
      disabled: !count && (requiresDatasetExecution || !hasHistory) } satisfies AgentChoice;
  }).filter(choice => !reliabilityOnly || isReliabilitySupportedAgent(choice.harness, choice.name))
    .sort((a, b) => a.name.localeCompare(b.name) || a.harness.localeCompare(b.harness));
}

export function matchExperimentAgent(choices: readonly AgentChoice[], name: string, harness?: string) {
  if (harness !== undefined) return choices.find(item => item.id === experimentAgentKey(harness, name));
  const matching = choices.filter(item => item.name === name);
  return matching.length === 1 ? matching[0] : undefined;
}

import type { BenchmarkTarget } from '../../api/modules/evaluation/benchmark';
import type { DeviceSelection, ExperimentAgent, ExperimentAgentTarget } from '../../api/modules/evaluation/evaluation-requests';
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

type AgentSource =
  | { kind: 'trace' }
  | { kind: 'dataset'; reliability?: boolean }
  | { kind: 'benchmark'; targets?: readonly BenchmarkTarget[]; harbor?: boolean; reliabilityOnly?: boolean };

export function supportsDatasetExecution(target: ExperimentAgentTarget, reliability = false) {
  return target.supportsGenericTrace && (!reliability || target.supportsFaultInjection === true);
}

// A different host running an Agent with the same name cannot satisfy this selection.
export function findExperimentDevice(agents: readonly ExperimentAgent[] | undefined,
  device?: { targetKey?: string; selection: DeviceSelection }) {
  if (!device) return;
  const { clientId, platform, agent } = device.selection;
  return agents?.flatMap(item => item.targets).find(item => item.clientId === clientId &&
    item.platform === platform && item.agent === agent &&
    (device.targetKey === undefined || item.targetKey === device.targetKey));
}

export function datasetExecutionIssue(target: ExperimentAgentTarget | undefined, options: {
  server?: boolean; model?: string; reliability: boolean; multiTurn: boolean; skill: boolean;
}) {
  if (options.reliability && !target?.supportsFaultInjection) return 'faultInjectionRequired';
  if (!options.server && !target?.supportsGenericTrace) return 'hostUnavailable';
  if (options.model && !target?.models.some(item => item.id === options.model)) return 'modelUnavailable';
  if (options.multiTurn && !target?.supportsMultiTurn) return 'multiTurnRequired';
  if (options.skill && !target?.supportsSkillSnapshot) return 'snapshot';
}

type BenchmarkRequirements = { harness?: string; harbor: boolean; reliability: boolean };

export function supportsBenchmarkAgent(target: BenchmarkTarget, agent: string, options: BenchmarkRequirements) {
  const harness = experimentHarness(target.platform);
  return target.agents.includes(agent) &&
    (options.harness === undefined || experimentHarness(options.harness) === harness) &&
    !(options.harbor && isOpenCodeRuntime(agent, harness)) &&
    (!options.reliability || isReliabilitySupportedAgent(target.platform, agent));
}

export function benchmarkExecutionIssue(target: BenchmarkTarget | undefined, agent: string,
  options: BenchmarkRequirements & { model: string }) {
  if (!agent) return 'agentRequired';
  if (!target) return 'hostUnavailable';
  if (!supportsBenchmarkAgent(target, agent, options)) return 'agentMismatch';
  if (!target.ready && !target.canPrepare) {
    if (target.unavailableReasons.includes('BENCHMARK_EVALUATOR_UNAVAILABLE')) return 'benchmarkEvaluatorUnavailable';
    return target.missingCapabilities.length ? 'benchmarkWorkerRequired' : 'hostUnavailable';
  }
  if (options.harbor && !options.model) return 'modelRequired';
  if (options.model && !(target.agentModels?.[agent] ?? target.models).includes(options.model)) return 'modelUnavailable';
}

export function experimentAgentChoices(agents: readonly ExperimentAgent[] | undefined, source: AgentSource): AgentChoice[] {
  const benchmark = source.kind === 'benchmark';
  const { targets, harbor, reliabilityOnly } = benchmark ? source : {};
  const reliability = source.kind === 'dataset' && source.reliability;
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
  const ids = new Set(benchmark ? [...candidates.keys(), ...eligibleDevices.keys()] : candidates.keys());
  return [...ids].map(id => {
    const agent = candidates.get(id);
    const eligible = eligibleDevices.get(id);
    const harness = agent ? experimentCandidateHarness(agent) : eligible!.harness;
    const name = agent ? experimentAgentName(harness, agent.name) : eligible!.name;
    const count = benchmark ? eligible?.devices.size ?? 0
      : new Set(agent?.targets.filter(target => supportsDatasetExecution(target, reliability)).map(target => target.clientId)).size;
    const hasHistory = agent?.hasHistory ?? (agent !== undefined && !agent.executable);
    const status = count ? 'executable' : benchmark && !targets ? 'checking'
      : hasHistory ? 'historyOnly' : 'unavailable';
    return { id, name, harness, label: agent?.label || name, traceAgentName: agent?.traceAgentName, count, traces: agent?.traces, status,
      disabled: !count && !(source.kind === 'trace' && hasHistory) } satisfies AgentChoice;
  }).filter(choice => !reliabilityOnly || isReliabilitySupportedAgent(choice.harness, choice.name))
    .sort((a, b) => a.name.localeCompare(b.name) || a.harness.localeCompare(b.harness));
}

export function matchExperimentAgent(choices: readonly AgentChoice[], name: string, harness?: string) {
  if (harness !== undefined) return choices.find(item => item.id === experimentAgentKey(harness, name));
  const matching = choices.filter(item => item.name === name);
  return matching.length === 1 ? matching[0] : undefined;
}

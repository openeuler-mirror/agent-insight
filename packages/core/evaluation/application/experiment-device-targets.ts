import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DeviceLifecycleService } from '../../foundation/device-management/device-lifecycle-service';
import type { ExperimentDeviceTarget, ExperimentService } from '../interfaces/experiment-service';
import { experimentAgentKey } from '../interfaces/experiment-agent-identity';
import { currentTeamDirectory, teamDeviceEvaluationVersion, harborDeviceEvaluationVersion, evaluationCapabilities, supportsDeviceSkill, deviceEvaluationKind, isEnterpriseEvaluationAgent, isNativeEvaluationAgent } from '../../foundation/device-protocol/evaluation-execution';

export function createExperimentDeviceTargets(
  devices: Pick<DeviceLifecycleService, 'listRegistered'>,
  fixedDevice?: { clientId: string; canUse(context: WorkspaceContext): boolean },
): ExperimentService['listDeviceExecutionTargets'] {
  return async context => {
    const registered = (await devices.listRegistered(context)).filter(device => device.id !== fixedDevice?.clientId)
      .sort((left, right) => Number(right.status === 'online') - Number(left.status === 'online') ||
        (right.lastSeenAt ?? '').localeCompare(left.lastSeenAt ?? '') || left.id.localeCompare(right.id));
    const candidates = new Map<string, {
      name: string; label: string; platform: string; frameworks: string[]; executable: boolean;
      targets: ExperimentDeviceTarget[]; traceAgentName?: string;
    }>();
    function add(name: string, label: string, target: ExperimentDeviceTarget, online: boolean, traceName?: string) {
      const key = experimentAgentKey(target.platform, name);
      const candidate = candidates.get(key) ?? { name, label, platform: target.platform, frameworks: [target.platform],
        executable: false, targets: [] };
      if (traceName && !candidate.traceAgentName) candidate.traceAgentName = traceName;
      if (online && target.supportsGenericTrace) {
        candidate.targets.push(target);
        candidate.executable = true;
      }
      candidates.set(key, candidate);
    }
    for (const device of registered) {
      const command = device.commands?.find(item => item.type === deviceEvaluationKind && item.version === harborDeviceEvaluationVersion);
      const online = device.status === 'online' && !!command;
      const capabilities = evaluationCapabilities(command?.inventory);
      for (const platform of device.platforms) {
        const base = { targetKey: 'registered-device', clientId: device.id, hostname: device.hostname,
          ...(!device.hostname && device.name && { host: device.name }),
          platform: platform.id, supportsFaultInjection: false };
        const models = (ids: readonly string[]) => [...new Set(ids)].filter(id => id.length <= 256).map(id => ({ id, label: id }));
        if (online && platform.id === 'opencode' && platform.evaluationAgents === undefined) {
          add('opencode', 'OpenCode', { ...base, agent: 'opencode', supportsGenericTrace: true,
            models: models((platform.models ?? []).filter(model => /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/.test(model))) }, online);
        }
        const supportsSkillSnapshot = online && supportsDeviceSkill(capabilities, platform.id);
        const supportsMultiTurn = platform.id === 'opencode' && capabilities.multiTurn;
        const agents = platform.evaluationAgents ?? (platform.id === 'opencode' && (supportsSkillSnapshot || supportsMultiTurn) ? [{ id: 'build', label: 'build', models: [] }] : []);
        for (const agent of agents) {
          if (!isNativeEvaluationAgent({ platform: platform.id, agent: agent.id })) continue;
          if (!online && (platform.id !== 'openjiuwen' || !isEnterpriseEvaluationAgent(agent.id))) continue;
          const team = platform.id === 'openjiuwen' && isEnterpriseEvaluationAgent(agent.id) &&
            device.commands?.some(command => command.type === deviceEvaluationKind && command.version === teamDeviceEvaluationVersion)
            && 'teamAssets' in agent ? agent : undefined;
          const teamSync = team?.teamSync && { ...team.teamSync };
          if (teamSync) {
            const now = Date.now();
            for (const kind of ['agent_group', 'swarm_skill'] as const) {
              if (!currentTeamDirectory(teamSync[kind], now)) teamSync[kind] = { state: 'failed' };
            }
          }
          const teamAssets = team?.teamAssets?.filter(asset => teamSync?.[asset.kind].state !== 'failed');
          // Clients installed before the display name change still send the CLI label.
          const label = platform.id === 'xiaoo' && agent.id === 'xiaoo' ? agent.id : agent.label;
          add(agent.id, label, { ...base, ...(teamAssets && { teamAssets }), ...(teamSync && { teamSync }),
            ...(team?.teamQuota && { teamQuota: team.teamQuota }), agent: agent.id, supportsGenericTrace: true, ...(supportsSkillSnapshot && { supportsSkillSnapshot }),
            ...(supportsSkillSnapshot && capabilities.parallelSkillCases && { supportsParallelSkillCases: true }),
            ...(supportsMultiTurn && { supportsMultiTurn }),
            models: models(platform.id === 'opencode' ? platform.models ?? [] : agent.models) }, online, 'traceAgentName' in agent ? agent.traceAgentName : undefined);
        }
      }
    }
    if (fixedDevice?.canUse(context)) {
      add('opencode', 'OpenCode', { targetKey: 'device', clientId: fixedDevice.clientId, platform: 'opencode', agent: 'opencode',
        models: [], supportsGenericTrace: true, supportsFaultInjection: false }, true);
    }
    return { agents: [...candidates.values()] };
  };
}

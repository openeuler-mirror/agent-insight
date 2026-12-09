import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DeviceLifecycleService } from '../../foundation/device-management/device-lifecycle-service';
import type { ExperimentDeviceTarget, ExperimentService } from '../interfaces/experiment-service';
import { experimentAgentKey } from '../interfaces/experiment-agent-identity';
import { isNativeEvaluationAgent } from '../../foundation/device-protocol/evaluation-execution';

export function createExperimentDeviceTargets(
  devices: Pick<DeviceLifecycleService, 'listRegistered'>,
  fixedDevice?: { clientId: string; canUse(context: WorkspaceContext): boolean },
): ExperimentService['listDeviceExecutionTargets'] {
  return async context => {
    const registered = (await devices.listRegistered(context)).filter(device => device.status === 'online' && device.id !== fixedDevice?.clientId);
    const candidates = new Map<string, {
      name: string; label: string; platform: string; frameworks: string[]; executable: boolean;
      targets: ExperimentDeviceTarget[]; traceNames: Set<string>;
    }>();
    function add(name: string, label: string, target: ExperimentDeviceTarget, traceName?: string) {
      const key = experimentAgentKey(target.platform, name);
      const candidate = candidates.get(key) ?? { name, label, platform: target.platform, frameworks: [target.platform],
        executable: false, targets: [], traceNames: new Set<string>() };
      if (traceName) candidate.traceNames.add(traceName);
      if (target.supportsGenericTrace) {
        candidate.targets.push(target);
        candidate.executable = true;
      }
      candidates.set(key, candidate);
    }
    for (const device of registered) {
      for (const platform of device.platforms) {
        const base = { targetKey: 'registered-device', clientId: device.id, hostname: device.hostname,
          platform: platform.id, supportsFaultInjection: false };
        const models = (ids: readonly string[]) => [...new Set(ids)].filter(id => id.length <= 256).map(id => ({ id, label: id }));
        if (platform.id === 'opencode' && platform.evaluationAgents === undefined) {
          add('opencode', 'OpenCode', { ...base, agent: 'opencode', supportsGenericTrace: true,
            models: models((platform.models ?? []).filter(model => /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/.test(model))) });
        }
        for (const agent of platform.evaluationAgents ?? []) {
          if (!isNativeEvaluationAgent({ platform: platform.id, agent: agent.id })) continue;
          add(agent.id, agent.label, { ...base, agent: agent.id, supportsGenericTrace: true,
            models: models(platform.id === 'opencode' ? platform.models ?? [] : agent.models) }, agent.traceAgentName);
        }
      }
    }
    if (fixedDevice?.canUse(context)) {
      add('opencode', 'OpenCode', { targetKey: 'device', clientId: fixedDevice.clientId, platform: 'opencode', agent: 'opencode',
        models: [], supportsGenericTrace: true, supportsFaultInjection: false });
    }
    return { agents: [...candidates.values()].map(({ traceNames, ...candidate }) => ({ ...candidate,
      ...(traceNames.size === 1 && { traceAgentName: [...traceNames][0] }),
    })) };
  };
}

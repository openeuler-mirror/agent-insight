import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DeviceLifecycleService } from '../../foundation/device-management/device-lifecycle-service';
import type { ExperimentDeviceTarget, ExperimentService } from '../interfaces/experiment-service';
import { isNativeEvaluationAgent } from '../../foundation/device-protocol/evaluation-execution';

export function createExperimentDeviceTargets(
  devices: Pick<DeviceLifecycleService, 'listRegistered'>,
  fixedDevice?: { clientId: string; canUse(context: WorkspaceContext): boolean },
): ExperimentService['listDeviceExecutionTargets'] {
  return async context => {
    const candidates = new Map<string, { name: string; label: string; frameworks: string[]; executable: true; targets: ExperimentDeviceTarget[] }>();
    function add(name: string, label: string, target: ExperimentDeviceTarget) {
      const candidate = candidates.get(name) ?? { name, label, frameworks: [target.platform], executable: true, targets: [] };
      candidate.targets.push(target);
      candidates.set(name, candidate);
    }
    for (const device of await devices.listRegistered(context)) {
      if (device.status !== 'online' || device.id === fixedDevice?.clientId) continue;
      const registered = { targetKey: 'registered-device', clientId: device.id, hostname: device.hostname,
        supportsGenericTrace: true, supportsFaultInjection: false };
      const platform = device.platforms.find(value => value.id === 'opencode');
      if (platform) add('opencode', 'OpenCode', {
        ...registered, platform: platform.id, agent: 'opencode',
        models: [...new Set(platform.models ?? [])].filter(model => model.length <= 256 &&
          /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/.test(model)).map(id => ({ id, label: id })),
      });
      for (const reported of device.platforms) for (const agent of reported.evaluationAgents ?? []) {
        if (!isNativeEvaluationAgent({ platform: reported.id, agent: agent.id })) continue;
        const models = [...new Set(agent.models)].filter(id => id.length <= 256).map(id => ({ id, label: id }));
        add(agent.id, agent.label, { ...registered, platform: reported.id, agent: agent.id, models });
      }
    }
    if (fixedDevice?.canUse(context)) {
      add('opencode', 'OpenCode', { targetKey: 'device', clientId: fixedDevice.clientId, platform: 'opencode', agent: 'opencode',
        models: [], supportsGenericTrace: true, supportsFaultInjection: false });
    }
    return { agents: [...candidates.values()] };
  };
}

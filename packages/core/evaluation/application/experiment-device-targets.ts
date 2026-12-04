import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DeviceLifecycleService } from '../../foundation/device-management/device-lifecycle-service';
import type { ExperimentDeviceTarget, ExperimentService } from '../interfaces/experiment-service';

export function createExperimentDeviceTargets(
  devices: Pick<DeviceLifecycleService, 'listRegistered'>,
  fixedDevice?: { clientId: string; canUse(context: WorkspaceContext): boolean },
): ExperimentService['listDeviceExecutionTargets'] {
  return async context => {
    const targets: ExperimentDeviceTarget[] = (await devices.listRegistered(context)).flatMap(device => {
      const platform = device.platforms.find(value => value.id === 'opencode');
      if (!platform || device.status !== 'online' || device.id === fixedDevice?.clientId) return [];
      return [{
        targetKey: 'registered-device', clientId: device.id, hostname: device.hostname,
        platform: platform.id, agent: 'opencode',
        models: [...new Set(platform.models ?? [])].filter(model => model.length <= 256 &&
          /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/.test(model)).map(id => ({ id, label: id })),
        supportsGenericTrace: true, supportsFaultInjection: false,
      }];
    });
    if (fixedDevice?.canUse(context)) {
      targets.push({ targetKey: 'device', clientId: fixedDevice.clientId, platform: 'opencode', agent: 'opencode',
        models: [], supportsGenericTrace: true, supportsFaultInjection: false });
    }
    return { agents: targets.length ? [{ name: 'opencode', label: 'OpenCode', frameworks: ['opencode'], executable: true, targets }] : [] };
  };
}

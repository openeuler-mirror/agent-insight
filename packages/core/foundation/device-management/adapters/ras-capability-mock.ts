import type { CallContext } from '../../common/context/call-context';
import type { RasPlatform } from '../device-management-service';
import type { RasCapabilityService, RasGlobalEnvelope } from '../ras-capability-service';

export function createRasCapabilityMock(now = Date.now): RasCapabilityService {
  const values = new Map<string, RasGlobalEnvelope>();
  const key = ({ projectId }: CallContext, platform: RasPlatform) => JSON.stringify([projectId, platform]);
  const stamp = () => new Date(now()).toISOString();
  const createdAt = stamp();
  const sample = {
    id: 'sample-timeout', parentId: 'sample-health', domainId: 'sample-health', anomalyKind: 'timeout',
    detects: 'Synthetic timeout for configuration preview.',
  };
  function readConfig(context: CallContext, platform: RasPlatform): RasGlobalEnvelope {
    return structuredClone(values.get(key(context, platform)) ?? {
      platform, syncEnabled: false, revision: 0, updatedAt: createdAt, config: {
        enabled: true, detectors: { 'sample-health': { enabled: true } }, recovery: { notify_user_on_warning: false },
      },
    });
  }
  return {
    catalog() {
      return { version: 1, domains: [{ id: 'sample-health', kinds: ['timeout'],
        configSchema: { enabled: { type: 'boolean' } }, configDefaults: { enabled: true },
        label: { zh: '模拟运行状态', en: 'Mock runtime health' }, submodes: [{ ...sample }] }],
        submodes: [{ ...sample }], recovery: { global: { notify_user_on_warning: false }, actions: [] },
        kindLabels: { timeout: { zh: '超时', en: 'Timeout' } } };
    },
    readConfig,
    saveConfig(context, platform, change) {
      const previous = readConfig(context, platform);
      const updated = { ...previous, ...structuredClone(change), revision: previous.revision + 1, updatedAt: stamp() };
      values.set(key(context, platform), updated);
      return structuredClone(updated);
    },
  };
}

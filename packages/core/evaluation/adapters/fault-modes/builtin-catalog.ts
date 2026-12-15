import type { FaultModeService } from '../../interfaces/fault-mode-service';
import catalog from './builtin-catalog.json';

export function createBuiltinFaultModes(): FaultModeService {
  return {
    async list(_context, platform) {
      const items = catalog.filter(item => !platform || item.supportedPlatforms.includes(platform));
      return {
        registryVersion: 'fault-modes@2',
        items: items.map(item => ({
          ...structuredClone(item),
          parameters: item.submodes.map(mode => ({ key: mode.id, label: mode.name, type: 'string' })),
        })),
      };
    },
  };
}

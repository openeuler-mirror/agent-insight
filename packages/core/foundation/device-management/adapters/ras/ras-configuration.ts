import type { CallContext } from '../../../common/context/call-context';
import { createSettingDocument } from '../../../settings/adapters/setting-transactions';
import type { TransactionRunner } from '../../../storage/storage-interfaces/transaction-session';
import { deviceManagementError } from '../../device-management-input';
import type { RasField, RasPlatform, RasSchema, RasValue } from '../../device-management-service';
import type { RasCapabilityService, RasGlobalConfig, RasGlobalEnvelope } from '../../ras-capability-service';
import builtinCatalog from './builtin-catalog.json';
import builtinDefaults from './builtin-defaults.json';

interface CatalogProperty { type: string; title?: string; minimum?: number; maximum?: number }

export const rasPlatforms: readonly RasPlatform[] = ['opencode', 'openjiuwen', 'xiaoo'];
const version = 'ras-config@1';
const detectorSections = builtinCatalog.domains.map(domain => {
  const entries: [string, CatalogProperty][] = Object.entries(domain.configSchema.properties);
  const fields: RasField[] = entries.flatMap(([name, definition]) =>
    definition.type === 'boolean' || definition.type === 'integer' || definition.type === 'number'
      ? [{ key: `detectors.${domain.id}.${name}`, type: definition.type, label: definition.title ?? name,
        min: definition.minimum, max: definition.maximum }] : []);
  return { key: 'detectors.' + domain.id, title: domain.label.en, titleZh: domain.label.zh, fields };
});
const sections: RasSchema['sections'] = [
  { key: 'enabled', title: 'Agent RAS', fields: [{ key: 'enabled', label: 'Enable Agent RAS', labelZh: '启用 Agent RAS', type: 'boolean' }] },
  ...detectorSections,
  { key: 'recovery', title: 'Recovery', titleZh: '恢复', fields: [{ key: 'recovery.notify_user_on_warning',
    label: 'Notify on warning', labelZh: '警告时通知用户', type: 'boolean' }] },
];
const fields = new Map(sections.flatMap(section => section.fields).map(field => [field.key, field]));
const titles: Record<RasPlatform, string> = { opencode: 'OpenCode RAS', openjiuwen: 'openJiuwen RAS', xiaoo: 'xiaO RAS' };

function flattened(config: RasGlobalConfig): Record<string, RasValue> {
  const entries = Object.entries(config.detectors).flatMap(([detector, settings]) => Object.entries(settings)
    .map(([key, value]) => [`detectors.${detector}.${key}`, value] as const));
  return Object.fromEntries([
    ['enabled', config.enabled], ['recovery.notify_user_on_warning', config.recovery.notify_user_on_warning],
    ...entries,
  ]) as Record<string, RasValue>;
}

export function validateRasOverrides(values: Record<string, RasValue>) {
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    const valid = field?.type === 'boolean' ? typeof value === 'boolean' : !!field && typeof value === 'number' &&
      Number.isFinite(value) && (field.type !== 'integer' || Number.isInteger(value)) &&
      (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max);
    if (!valid) throw deviceManagementError('DEVICE_CONFIGURATION_INVALID_OVERRIDE', 'invalid-input', 'Invalid device configuration field or value.');
  }
}

export function nativeRasSchema(platform: RasPlatform): RasSchema {
  return { platform, configVersion: version, title: titles[platform], defaults: flattened(builtinDefaults), sections: structuredClone(sections) };
}

export function nestedRasConfig(flat: Record<string, RasValue>): RasGlobalConfig {
  const detectors: RasGlobalConfig['detectors'] = {};
  for (const domain of builtinCatalog.domains) {
    const prefix = `detectors.${domain.id}.`;
    detectors[domain.id] = Object.fromEntries(Object.entries(flat).filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value]));
  }
  return { enabled: flat.enabled === true, detectors, recovery: { notify_user_on_warning: flat['recovery.notify_user_on_warning'] === true } };
}

export function createStoredRasCapabilities(runner: TransactionRunner<CallContext>, now = Date.now): RasCapabilityService {
  function settings(platform: RasPlatform) {
    return createSettingDocument<RasGlobalEnvelope>(runner, 'global-ras:' + platform, 'project', () => ({
      platform, syncEnabled: false, revision: 0, updatedAt: new Date(0).toISOString(), config: structuredClone(builtinDefaults),
    }));
  }
  return {
    catalog() {
      return { ...structuredClone(builtinCatalog), kindLabels: Object.assign({}, ...builtinCatalog.domains.map(domain => domain.kindLabels)) };
    },
    readConfig: (context, platform) => settings(platform).read(context),
    saveConfig(context, platform, input) {
      if (input.config) validateRasOverrides(flattened(input.config));
      return settings(platform).update(context, current => ({
        ...current, ...input,
        config: input.config ? nestedRasConfig({ ...flattened(builtinDefaults), ...flattened(input.config) }) : current.config,
        revision: current.revision + 1, updatedAt: new Date(now()).toISOString(),
      }));
    },
  };
}

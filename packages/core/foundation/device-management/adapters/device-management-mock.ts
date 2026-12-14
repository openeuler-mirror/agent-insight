import { createHash, randomUUID } from 'node:crypto';
import type { CallContext } from '../../common/context/call-context';
import { deviceManagementError } from '../device-management-input';
import type { DeviceManagementService, PlatformClient, RasDelivery, RasPlatform, RasSchema, RasValue } from '../device-management-service';

interface SavedConfig {
  revision: number;
  override: Record<string, RasValue>;
  delivery: RasDelivery;
  loadedAt?: number;
  savedAt: number;
}

const version = 'ras-mock-v1';
const defaults = { enabled: true, retryLimit: 3 };
const fields = [
  { key: 'enabled', label: 'Enable recovery', type: 'boolean' },
  { key: 'retryLimit', label: 'Retry limit', type: 'integer', min: 0, max: 10 },
] satisfies RasSchema['sections'][number]['fields'];
const schemaOf = (platform: RasPlatform): RasSchema => ({
  platform, configVersion: version, title: 'Mock device recovery',
  defaults: { ...defaults }, sections: [{ key: 'recovery', title: 'Recovery', fields: structuredClone(fields) }],
});

export function createDeviceManagementMock(
  now: () => number = Date.now, registered: (context: CallContext) => PlatformClient[] | Promise<PlatformClient[]> = () => [],
): DeviceManagementService {
  const configs = new Map<string, SavedConfig>();
  const devices: PlatformClient[] = [
    { id: 'device-mock-online', name: 'Mock OpenCode client', hostname: 'mock-online', status: 'online',
      lastSeenAt: new Date(now()).toISOString(), platforms: [{ id: 'opencode', version: 'mock-v1', models: ['mock-model'] }] },
    { id: 'device-mock-offline', name: 'Mock openJiuwen client', hostname: 'mock-offline', status: 'offline',
      lastSeenAt: new Date(now() - 3_600_000).toISOString(), platforms: [{ id: 'openjiuwen' }] },
  ];

  const available = async (context: CallContext) => [...await registered(context), ...devices];

  const configKey = (context: CallContext, clientId: string, platform: RasPlatform) =>
    JSON.stringify([context.projectId, context.principalId, clientId, platform]);

  async function get(context: CallContext, clientId: string, platform: RasPlatform) {
    const client = (await available(context)).find(item => item.id === clientId && item.platforms.some(p => p.id === platform));
    if (!client) throw deviceManagementError('DEVICE_MANAGEMENT_CLIENT_NOT_FOUND', 'not-found', 'Client or platform not found.');
    const key = configKey(context, clientId, platform);
    let config = configs.get(key);
    if (!config) {
      config = { revision: 0, savedAt: now(), override: {},
        delivery: { status: 'saved', configRef: randomUUID(), configVersion: version + '-0' } };
      configs.set(key, config);
    }
    return { client, config };
  }

  function enqueue(client: PlatformClient, config: SavedConfig): RasDelivery {
    if (client.status !== 'online') {
      config.loadedAt = undefined;
      config.delivery = { ...config.delivery, status: 'notify_failed',
        error: { code: 'DEVICE_MOCK_OFFLINE', message: 'Mock client is offline.' } };
    } else {
      config.delivery = { configRef: config.delivery.configRef, configVersion: config.delivery.configVersion, status: 'sync_notified' };
      config.loadedAt = now() + 3000;
    }
    return structuredClone(config.delivery);
  }

  function checkRevision(config: SavedConfig, expectedRevision: number) {
    if (config.revision !== expectedRevision) {
      throw deviceManagementError('DEVICE_CONFIGURATION_REVISION_CONFLICT', 'conflict', 'Device configuration changed. Reload before publishing.');
    }
  }

  function save(config: SavedConfig, values: Record<string, RasValue>) {
    for (const [key, value] of Object.entries(values)) {
      const field = fields.find(item => item.key === key);
      if (!field || (field.type === 'boolean' ? typeof value !== 'boolean' :
        typeof value !== 'number' || !Number.isInteger(value) || value < field.min || value > field.max)) {
        throw deviceManagementError('DEVICE_CONFIGURATION_INVALID_OVERRIDE', 'invalid-input', 'Invalid device configuration field or value.');
      }
    }
    config.override = { ...values };
    config.revision++;
    config.savedAt = now();
    config.delivery = { status: 'saved', configRef: randomUUID(), configVersion: version + '-' + config.revision };
    config.loadedAt = undefined;
  }

  return {
    async listClients(context, { page, pageSize, status, keyword }) {
      const normalized = keyword?.toLowerCase();
      const matching = (await available(context)).filter(item => (!status || item.status === status) && (!normalized ||
        [item.id, item.name, item.hostname].some(text => text?.toLowerCase().includes(normalized))));
      return { items: structuredClone(matching.slice((page - 1) * pageSize, page * pageSize)), page, pageSize, total: matching.length };
    },
    async readSchema(_context, platform) {
      return schemaOf(platform);
    },
    async readConfig(context, clientId, platform) {
      const { config } = await get(context, clientId, platform);
      if (config.loadedAt !== undefined && now() >= config.loadedAt) {
        config.delivery = { ...config.delivery, status: 'ras_loaded' };
        config.loadedAt = undefined;
      }
      return {
        clientId, platform, revision: config.revision, effectiveConfig: { ...defaults, ...config.override },
        fieldSources: Object.fromEntries(fields.map(item => [item.key, Object.hasOwn(config.override, item.key) ? 'client_override' : 'builtin'])),
        delivery: structuredClone(config.delivery),
      };
    },
    async saveConfig(context, clientId, platform, input) {
      const { client, config } = await get(context, clientId, platform);
      checkRevision(config, input.expectedRevision);
      save(config, input.overrideDiff);
      const delivery = input.sync ? enqueue(client, config) : structuredClone(config.delivery);
      const sync = delivery.error ? { status: 'failed', error: delivery.error } : undefined;
      return { ...delivery, revision: config.revision, ...(sync ? { sync } : {}) };
    },
    async resetConfig(context, clientId, platform, expectedRevision) {
      const { config } = await get(context, clientId, platform);
      checkRevision(config, expectedRevision);
      save(config, {});
      return { ...config.delivery, revision: config.revision };
    },
    async readSnapshot(context, clientId, configRef) {
      const client = (await available(context)).find(item => item.id === clientId);
      for (const item of client?.platforms ?? []) {
        const config = configs.get(configKey(context, clientId, item.id));
        const expires = (config?.savedAt ?? 0) + 10 * 60_000;
        if (config && config.delivery.configRef === configRef && expires > now()) {
          const configData = { ...defaults, ...config.override };
          return { configRef, clientId, platform: item.id, scope: 'client', schemaVersion: version,
            configVersion: config.delivery.configVersion,
            checksum: 'sha256:' + createHash('sha256').update(JSON.stringify(configData)).digest('hex'),
            correlation: null, expiresAt: new Date(expires).toISOString(), config: configData };
        }
      }
      throw deviceManagementError('DEVICE_CONFIG_SNAPSHOT_NOT_FOUND', 'not-found', 'Configuration snapshot not found.');
    },
    async recordConfigLoad(context, clientId, platform, input) {
      const { config } = await get(context, clientId, platform);
      const expected = 'sha256:' + createHash('sha256').update(JSON.stringify({ ...defaults, ...config.override })).digest('hex');
      if (input.configVersion !== config.delivery.configVersion || (input.checksum && expected !== input.checksum)) {
        throw deviceManagementError('DEVICE_CONFIG_VERSION_MISMATCH', 'conflict', 'The reported configuration version does not match.');
      }
      const status = input.status === 'loaded' ? 'ras_loaded' : input.status === 'written' ? 'written' :
        input.status === 'failed' ? 'load_failed' : 'version_mismatch';
      config.delivery = { configRef: config.delivery.configRef, configVersion: config.delivery.configVersion, status };
      config.loadedAt = undefined;
      return { ok: true, deliveryStatus: status };
    },
    async syncConfig(context, clientId, platform, configRef) {
      const { client, config } = await get(context, clientId, platform);
      if (configRef && configRef !== config.delivery.configRef) {
        throw deviceManagementError('DEVICE_CONFIGURATION_REFERENCE_CONFLICT', 'conflict', 'The requested configuration is stale.');
      }
      return enqueue(client, config);
    },
  };
}

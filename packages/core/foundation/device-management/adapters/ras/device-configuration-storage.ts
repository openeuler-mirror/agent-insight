import { createHash, randomUUID } from 'node:crypto';
import type { CallContext } from '../../../common/context/call-context';
import { createSettingDocument } from '../../../settings/adapters/setting-transactions';
import type { TransactionRunner } from '../../../storage/storage-interfaces/transaction-session';
import { deviceManagementError } from '../../device-management-input';
import type { DeviceManagementService, PlatformClient, PublishRasConfig, RasDelivery, RasDeviceSnapshot, RasPlatform, RasValue } from '../../device-management-service';
import { nativeRasSchema, nestedRasConfig, rasPlatforms, validateRasOverrides } from './ras-configuration';

interface State {
  revision: number;
  override: Record<string, RasValue>;
  delivery: RasDelivery;
  snapshot?: RasDeviceSnapshot;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const waiting = (status: RasDelivery['status']) => status === 'sync_pending' || status === 'pulling';
const stale = () => deviceManagementError('DEVICE_CONFIGURATION_REFERENCE_CONFLICT', 'conflict', 'The requested configuration is stale.');
const missing = () => deviceManagementError('DEVICE_CONFIG_SNAPSHOT_NOT_FOUND', 'not-found', 'Configuration snapshot not found.');

export function createStoredDeviceConfiguration(
  runner: TransactionRunner<CallContext>, registered: (context: CallContext) => Promise<PlatformClient[]>, now = Date.now,
): DeviceManagementService {
  const live = (snapshot: RasDeviceSnapshot) => Date.parse(snapshot.expiresAt) > now();
  async function owns(context: CallContext, clientId: string, platform: RasPlatform) {
    const device = (await registered(context)).find(item => item.id === clientId && item.platforms.some(entry => entry.id === platform));
    if (!device) throw deviceManagementError('DEVICE_MANAGEMENT_CLIENT_NOT_FOUND', 'not-found', 'Client or platform not found.');
  }
  function document(clientId: string, platform: RasPlatform) {
    const key = digest([clientId, platform]);
    return createSettingDocument<State>(runner, 'device-ras:' + key, 'principal', () => ({
      revision: 0, override: {},
      delivery: { status: 'saved', configRef: 'default-' + key, configVersion: nativeRasSchema(platform).configVersion + '-0' },
    }));
  }
  function snapshot(state: State, clientId: string, platform: RasPlatform, sync: boolean): State {
    const schema = nativeRasSchema(platform);
    const config = { ...nestedRasConfig({ ...schema.defaults, ...state.override }) };
    const configRef = randomUUID();
    const configVersion = schema.configVersion + '-' + state.revision + '-' + configRef;
    const delivery = { status: sync ? 'sync_pending' as const : 'saved' as const, configRef, configVersion };
    const item: RasDeviceSnapshot = {
      configRef, configVersion, clientId, platform, scope: 'client', schemaVersion: schema.configVersion,
      checksum: 'sha256:' + digest(config), correlation: null, expiresAt: new Date(now() + 600_000).toISOString(), config,
    };
    return { ...state, delivery, snapshot: item };
  }
  function current(state: State) {
    return state.snapshot && live(state.snapshot) ? state.snapshot : undefined;
  }
  async function save(context: CallContext, clientId: string, platform: RasPlatform, input: PublishRasConfig) {
    validateRasOverrides(input.overrideDiff);
    await owns(context, clientId, platform);
    const updated = await document(clientId, platform).update(context, state => {
      if (input.expectedRevision !== state.revision) throw deviceManagementError(
        'DEVICE_CONFIGURATION_REVISION_CONFLICT', 'conflict', 'Device configuration changed. Reload before publishing.',
      );
      return snapshot({ ...state, revision: state.revision + 1, override: input.overrideDiff }, clientId, platform, input.sync);
    });
    return { ...updated.delivery, revision: updated.revision };
  }
  return {
    async listClients(context, query) {
      const keyword = query.keyword?.toLowerCase();
      const matching = (await registered(context)).filter(item => (!query.status || query.status === item.status) &&
        (!keyword || [item.name, item.id, item.hostname].some(value => value?.toLowerCase().includes(keyword))));
      const offset = (query.page - 1) * query.pageSize;
      return { ...query, items: matching.slice(offset, offset + query.pageSize), total: matching.length };
    },
    async readSchema(_context, platform) { return nativeRasSchema(platform); },
    async readConfig(context, clientId, platform) {
      await owns(context, clientId, platform);
      const state = await document(clientId, platform).read(context);
      const defaults = nativeRasSchema(platform).defaults;
      const expired = waiting(state.delivery.status) && !current(state);
      return {
        clientId, platform, revision: state.revision, effectiveConfig: { ...nestedRasConfig({ ...defaults, ...state.override }) },
        fieldSources: Object.fromEntries(Object.keys(defaults).map(key => [key, Object.hasOwn(state.override, key) ? 'client_override' : 'builtin'])),
        delivery: expired ? { ...state.delivery, status: 'notify_failed',
          error: { code: 'DEVICE_CONFIGURATION_SNAPSHOT_EXPIRED', message: 'Request synchronization again to publish a fresh snapshot.' } } : state.delivery,
      };
    },
    saveConfig: save,
    resetConfig: (context, clientId, platform, expectedRevision) =>
      save(context, clientId, platform, { expectedRevision, overrideDiff: {}, sync: false }),
    async syncConfig(context, clientId, platform, ref) {
      await owns(context, clientId, platform);
      const value = await document(clientId, platform).update(context, state => {
        if (ref && ref !== state.delivery.configRef) throw stale();
        return current(state) ? { ...state, delivery: { ...state.delivery, status: 'sync_pending', error: undefined } } :
          snapshot(state, clientId, platform, true);
      });
      return value.delivery;
    },
    async pendingConfigs(context, clientId) {
      const states = await Promise.all(rasPlatforms.map(platform => document(clientId, platform).read(context)));
      return states.flatMap(state => {
        const item = waiting(state.delivery.status) ? current(state) : undefined;
        return item ? [{ platform: item.platform, configRef: item.configRef, configVersion: item.configVersion, checksum: item.checksum }] : [];
      });
    },
    async readSnapshot(context, clientId, ref) {
      for (const platform of rasPlatforms) {
        const store = document(clientId, platform);
        const state = await store.read(context);
        const item = current(state);
        if (!item || item.configRef !== ref) continue;
        if (state.delivery.status === 'sync_pending' && state.delivery.configRef === ref) {
          await store.update(context, row => row.delivery.status === 'sync_pending' && row.delivery.configRef === ref
            ? { ...row, delivery: { ...row.delivery, status: 'pulling' } } : row);
        }
        return item;
      }
      throw missing();
    },
    async recordConfigLoad(context, clientId, platform, input) {
      const statuses = { written: 'written', loaded: 'ras_loaded', failed: 'load_failed', version_mismatch: 'version_mismatch' } as const;
      const state = await document(clientId, platform).update(context, row => {
        const item = current(row);
        if (!item || item.configVersion !== input.configVersion || (input.checksum && input.checksum !== item.checksum)) {
          throw deviceManagementError('DEVICE_CONFIG_VERSION_MISMATCH', 'conflict', 'The reported configuration version does not match.');
        }
        if (row.delivery.status === 'ras_loaded' && input.status === 'written') return row;
        return { ...row, delivery: { ...row.delivery, status: statuses[input.status] } };
      });
      return { ok: true, deliveryStatus: state.delivery.status };
    },
  };
}

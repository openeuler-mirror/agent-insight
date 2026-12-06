import { createHash, randomUUID } from 'node:crypto';
import type { CallContext } from '../../../common/context/call-context';
import { createSettingDocument } from '../../../settings/adapters/setting-transactions';
import type { TransactionRunner } from '../../../storage/interfaces/transactional/session';
import { notifyWork } from '../../../storage/runtime/work-notifications';
import { registerTransactions } from '../../../storage/runtime/operation-host';
import { defineStatement } from '../../../storage/runtime/statements';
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
const documentKey = (clientId: string, platform: RasPlatform) => 'device-ras:' + digest([clientId, platform]);
const stale = () => deviceManagementError('DEVICE_CONFIGURATION_REFERENCE_CONFLICT', 'conflict', 'The requested configuration is stale.');
const missing = () => deviceManagementError('DEVICE_CONFIG_SNAPSHOT_NOT_FOUND', 'not-found', 'Configuration snapshot not found.');
const candidatesWithSettings = defineStatement<'read', { projectId: string; owners: string[]; keys: string[] },
  { owner_id: string; setting_key: string; payload_json: string }>('read', 'devices.pending-ras-configs',
  `SELECT owner_id,setting_key,payload_json FROM platform_setting_documents
   WHERE project_id=$1 AND owner_id=ANY($2::varchar[]) AND setting_key=ANY($3::varchar[])`,
  args => [args.projectId, args.owners, args.keys]);

export function createStoredDeviceConfiguration(
  runner: TransactionRunner<CallContext>, registered: (context: CallContext) => Promise<PlatformClient[]>, now = Date.now,
): DeviceManagementService {
  const live = (snapshot: RasDeviceSnapshot) => Date.parse(snapshot.expiresAt) > now();
  const records = registerTransactions(runner, 'project', 'devices.ras');
  const readCandidates = records.snapshot('read-config-candidates', (session, context, owners: string[], keys: string[]) =>
    session.query(candidatesWithSettings, { projectId: context.projectId, owners, keys }));
  async function owns(context: CallContext, clientId: string, platform: RasPlatform) {
    const device = (await registered(context)).find(item => item.id === clientId && item.platforms.some(entry => entry.id === platform));
    if (!device) throw deviceManagementError('DEVICE_MANAGEMENT_CLIENT_NOT_FOUND', 'not-found', 'Client or platform not found.');
  }
  function document(clientId: string, platform: RasPlatform) {
    const key = digest([clientId, platform]);
    return createSettingDocument<State>(runner, documentKey(clientId, platform), 'principal', () => ({
      revision: 0, override: {},
      delivery: { status: 'saved', configRef: 'default-' + key, configVersion: nativeRasSchema(platform).configVersion + '-0' },
    }), async (session, state) => {
      if (state.delivery.status === 'sync_pending') await notifyWork(session, 'device-execution');
    });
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
  async function pendingSnapshots(context: CallContext, clientId: string) {
    const states = await Promise.all(rasPlatforms.map(platform => document(clientId, platform).read(context)));
    return states.flatMap(state => {
      const item = waiting(state.delivery.status) ? current(state) : undefined;
      return item ? [item] : [];
    });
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
      return (await pendingSnapshots(context, clientId)).map(({ platform, configRef, configVersion, checksum }) => ({
        platform, configRef, configVersion, checksum,
      }));
    },
    pendingSnapshots,
    async pendingClients(context, candidates) {
      if (!candidates.length) return [];
      const ready = new Set<string>();
      for (let index = 0; index < candidates.length; index += 128) {
        const group = candidates.slice(index, index + 128);
        const desired = new Map(group.flatMap(candidate => rasPlatforms.map(platform => [documentKey(candidate.clientId, platform), candidate] as const)));
        const rows = await readCandidates(context, [...new Set(group.map(item => item.ownerId))], [...desired.keys()]);
        for (const row of rows) {
          const expected = desired.get(row.setting_key);
          if (!expected || expected.ownerId !== row.owner_id) continue;
          const state = JSON.parse(row.payload_json) as State | null;
          if (state && waiting(state.delivery.status) && current(state)?.clientId === expected.clientId) ready.add(expected.clientId);
        }
      }
      return [...ready];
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
        const acknowledgesWritten = input.status === 'loaded' && input.checksum &&
          (row.delivery.status === 'written' || row.delivery.status === 'ras_loaded');
        const item = acknowledgesWritten ? row.snapshot : current(row);
        if (!item || item.configVersion !== input.configVersion || (input.checksum && input.checksum !== item.checksum) ||
            (input.configRef && (input.configRef !== item.configRef || input.checksum !== item.checksum || row.delivery.status === 'saved' ||
              (input.status === 'loaded' && !acknowledgesWritten)))) {
          throw deviceManagementError('DEVICE_CONFIG_VERSION_MISMATCH', 'conflict', 'The reported configuration version does not match.');
        }
        if (row.delivery.status === 'ras_loaded' && input.status === 'written') return row;
        return { ...row, delivery: { ...row.delivery, status: statuses[input.status] } };
      });
      return { ok: true, deliveryStatus: state.delivery.status };
    },
  };
}

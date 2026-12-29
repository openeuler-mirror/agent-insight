import type { CallContext } from '../common/context/call-context';

export type DeviceStatus = 'online' | 'offline' | 'unbound';
export type RasPlatform = 'opencode' | 'openjiuwen' | 'xiaoo';
export type RasValue = string | number | boolean | null;

export interface DeviceCommandCapability {
  readonly inventory?: unknown;
  readonly type: string;
  readonly version: string;
}

export interface PlatformClient {
  id: string;
  name: string;
  hostname: string | null;
  status: DeviceStatus;
  lastSeenAt: string;
  agentVersion?: string;
  platforms: { id: RasPlatform; version?: string; models?: string[]; benchmarkAgents?: { id: string; models: string[] }[];
    evaluationAgents?: { id: string; label: string; models: string[]; traceAgentName?: string;
      teamSync?: import('../device-protocol/evaluation-execution').TeamCatalogSync; teamQuota?: import('../device-protocol/evaluation-execution').TeamQuota; teamAssets?: import('../device-protocol/evaluation-execution').TeamAsset[] }[] }[];
  commands?: readonly DeviceCommandCapability[];
}

export interface PlatformClientQuery {
  keyword?: string;
  status?: DeviceStatus;
  page: number;
  pageSize: number;
}

export interface RasField {
  key: string;
  label: string;
  type: 'boolean' | 'integer' | 'number';
  labelZh?: string;
  min?: number;
  max?: number;
}

export interface RasSchema {
  platform: RasPlatform;
  configVersion: string;
  title: string;
  defaults: Record<string, RasValue>;
  sections: { key: string; title: string; titleZh?: string; fields: RasField[] }[];
}

export interface PublishRasConfig {
  expectedRevision: number;
  overrideDiff: Record<string, RasValue>;
  sync: boolean;
}

export interface RasDelivery {
  status: 'saved' | 'sync_pending' | 'sync_notified' | 'pulling' | 'written' | 'ras_loaded' | 'notify_failed' | 'load_failed' | 'version_mismatch';
  configRef: string;
  configVersion: string;
  error?: { code: string; message: string };
}

export interface RasView {
  clientId: string;
  platform: RasPlatform;
  revision: number;
  effectiveConfig: Record<string, unknown>;
  fieldSources: Record<string, 'builtin' | 'client_override'>;
  delivery: RasDelivery;
}

export interface RasDeviceSnapshot {
  configRef: string;
  clientId: string;
  platform: RasPlatform;
  scope: 'client';
  schemaVersion: string;
  configVersion: string;
  checksum: string;
  correlation: null;
  expiresAt: string;
  config: Record<string, unknown>;
}

export interface DeviceManagementService {
  listClients(context: CallContext, query: PlatformClientQuery): Promise<PlatformClientQuery & { items: PlatformClient[]; total: number }>;
  readSchema(context: CallContext, platform: RasPlatform): Promise<RasSchema>;
  readConfig(context: CallContext, clientId: string, platform: RasPlatform): Promise<RasView>;
  saveConfig(context: CallContext, clientId: string, platform: RasPlatform, input: PublishRasConfig): Promise<RasDelivery & { revision: number }>;
  resetConfig(context: CallContext, clientId: string, platform: RasPlatform, expectedRevision: number): Promise<RasDelivery & { revision: number }>;
  readSnapshot(context: CallContext, clientId: string, configRef: string): Promise<RasDeviceSnapshot>;
  pendingConfigs?(context: CallContext, clientId: string): Promise<Pick<RasDeviceSnapshot, 'platform' | 'configRef' | 'configVersion' | 'checksum'>[]>;
  pendingSnapshots?(context: CallContext, clientId: string): Promise<RasDeviceSnapshot[]>;
  pendingClients?(context: CallContext, candidates: readonly { clientId: string; ownerId: string }[]): Promise<readonly string[]>;
  recordConfigLoad(context: CallContext, clientId: string, platform: RasPlatform, input: {
    status: 'written' | 'loaded' | 'failed' | 'version_mismatch'; configVersion: string; checksum?: string; configRef?: string;
  }): Promise<{ ok: true; deliveryStatus: RasDelivery['status'] }>;
  syncConfig(context: CallContext, clientId: string, platform: RasPlatform, configRef?: string): Promise<RasDelivery>;
}

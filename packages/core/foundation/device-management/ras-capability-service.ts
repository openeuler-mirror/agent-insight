import type { CallContext } from '../common/context/call-context';
import type { RasPlatform } from './device-management-service';

export interface RasGlobalConfig {
  enabled: boolean;
  detectors: Record<string, Record<string, unknown>>;
  recovery: { notify_user_on_warning: boolean };
}

export interface RasGlobalEnvelope {
  platform: RasPlatform;
  syncEnabled: boolean;
  revision: number;
  updatedAt: string;
  config: RasGlobalConfig;
  platformExtras?: Record<string, unknown>;
}

export interface RasCapabilityService {
  catalog(context: CallContext): object;
  readConfig(context: CallContext, platform: RasPlatform): RasGlobalEnvelope | Promise<RasGlobalEnvelope>;
  saveConfig(context: CallContext, platform: RasPlatform, change: Partial<Pick<RasGlobalEnvelope, 'syncEnabled' | 'config' | 'platformExtras'>>): RasGlobalEnvelope | Promise<RasGlobalEnvelope>;
}

import type { CallContext } from '../common/context/call-context';
import type { DeviceCommandCapability, PlatformClient } from './device-management-service';

export interface DeviceRegistrationDraft {
  name?: string;
  hostname?: string;
  agentVersion?: string;
}

export type DevicePlatformReport = PlatformClient['platforms'];
export const deviceCollectorInstallPrefix = 'device-install.collectors.';

export interface ExistingDeviceIdentity {
  readonly clientId: string;
  readonly credential: string;
}

export interface DeviceLifecycleService {
  issueInstallToken(context: CallContext, platform: 'macos' | 'linux', options?: { installCollectors?: boolean }): Promise<{ installToken: string; expiresAt: string }>;
  resolveInstallTokenOwner(projectId: string, token: string): Promise<string | undefined>;
  registerDevice(projectId: string, token: string, input: DeviceRegistrationDraft, platforms: DevicePlatformReport, existing?: ExistingDeviceIdentity): Promise<{
    clientId: string; user: string; deviceCredential: string; unboundPrevious: boolean; reused: boolean; control: null;
  }>;
  reportHeartbeat(projectId: string, credential: string, input: { agentVersion?: string }): Promise<{
    serverTime: string; nextHeartbeatSeconds: number; refreshCapabilities: boolean;
  }>;
  reportCapabilities(projectId: string, credential: string, revision: string, platforms: DevicePlatformReport): Promise<{
    acceptedRevision: string; serverTime: string;
  }>;
  resolveDevice(projectId: string, credential: string): Promise<{ clientId: string; principalId: string }>;
  reportCommandCapabilities(context: CallContext & { readonly ownerId?: string }, clientId: string,
    capabilities: readonly DeviceCommandCapability[]): Promise<void>;
  listRegistered(context: CallContext): Promise<PlatformClient[]>;
  authorizeControl(projectId: string, clientId: string, credential: string): Promise<{ clientId: string; user: string }>;
  updatePresence(projectId: string, clientId: string, connected: boolean): Promise<void>;
}

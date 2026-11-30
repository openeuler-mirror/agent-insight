import type { CallContext } from '../common/context/call-context';
import type { PlatformClient } from './device-management-service';

export interface DeviceRegistrationDraft {
  name?: string;
  hostname?: string;
  agentVersion?: string;
}

export type DevicePlatformReport = PlatformClient['platforms'];

export interface DeviceLifecycleService {
  issueInstallToken(context: CallContext, platform: 'macos' | 'linux'): Promise<{ installToken: string; expiresAt: string }>;
  registerDevice(projectId: string, token: string, input: DeviceRegistrationDraft, platforms: DevicePlatformReport): Promise<{
    clientId: string; user: string; deviceCredential: string; unboundPrevious: boolean; reused: boolean; control: null;
  }>;
  reportHeartbeat(projectId: string, credential: string, input: { agentVersion?: string }): Promise<{
    serverTime: string; nextHeartbeatSeconds: number; refreshCapabilities: boolean;
  }>;
  reportCapabilities(projectId: string, credential: string, revision: string, platforms: DevicePlatformReport): Promise<{
    acceptedRevision: string; serverTime: string;
  }>;
  resolveDevice(projectId: string, credential: string): Promise<{ clientId: string; principalId: string }>;
  listRegistered(context: CallContext): Promise<PlatformClient[]>;
  authorizeControl(projectId: string, clientId: string, credential: string): Promise<{ clientId: string; user: string }>;
  updatePresence(projectId: string, clientId: string, connected: boolean): Promise<void>;
}

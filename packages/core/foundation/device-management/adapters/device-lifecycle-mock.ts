import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { deviceCollectorInstallPrefix, type DeviceLifecycleService, type DevicePlatformReport } from '../device-lifecycle-service';
import type { PlatformClient } from '../device-management-service';
import { deviceManagementError } from '../device-management-input';

interface Install {
  projectId: string;
  principalId: string;
  expires: number;
}
interface Registration {
  projectId: string;
  user: string;
  client: PlatformClient;
  capabilityRevision?: string;
  lastSeen: number;
  disconnected: boolean;
}

const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
const authNeeded = () => deviceManagementError('DEVICE_CREDENTIAL_REQUIRED', 'unauthenticated', 'Valid device credentials are required.');
const missing = () => deviceManagementError('DEVICE_REGISTRATION_NOT_FOUND', 'not-found', 'Device registration not found.');

function statusOf(state: Registration, now: number): PlatformClient['status'] {
  return !state.disconnected && now - state.lastSeen < 90_000 ? 'online' : 'offline';
}

export function createDeviceLifecycleMock(now = Date.now): DeviceLifecycleService {
  const installs = new Map<string, Install>();
  const credentials = new Map<string, Registration>();
  const devices = new Map<string, Registration>();
  const stamp = () => new Date(now()).toISOString();

  function authenticate(projectId: string, credential: string) {
    const device = credentials.get(fingerprint(credential));
    if (!device || device.projectId !== projectId) throw authNeeded();
    return device;
  }

  function note(device: Registration) {
    device.disconnected = false;
    device.lastSeen = now();
    device.client.lastSeenAt = stamp();
  }

  function report(device: Registration, platforms: DevicePlatformReport) {
    device.client.platforms = structuredClone(platforms);
  }

  return {
    async issueInstallToken(context, _platform, options) {
      const time = now();
      for (const [id, previous] of installs) if (previous.expires <= time) installs.delete(id);
      const installToken = (options?.installCollectors ? deviceCollectorInstallPrefix : 'device-install-mock.') + randomBytes(32).toString('base64url');
      const expires = time + 10 * 60_000;
      installs.set(fingerprint(installToken), { projectId: context.projectId, principalId: context.principalId, expires });
      return { installToken, expiresAt: new Date(expires).toISOString() };
    },
    async resolveInstallTokenOwner(projectId, token) {
      const installation = installs.get(fingerprint(token));
      if (installation && installation.projectId === projectId && installation.expires > now()) return installation.principalId;
    },
    async registerDevice(projectId, token, input, platforms, existing) {
      const key = fingerprint(token);
      const installation = installs.get(key);
      if (!installation || installation.expires <= now() || installation.projectId !== projectId) {
        throw deviceManagementError('DEVICE_INSTALL_TOKEN_INVALID', 'unauthenticated', 'The device install token is invalid or expired.');
      }
      if (existing) {
        const device = authenticate(projectId, existing.credential);
        if (device.client.id !== existing.clientId || device.user !== installation.principalId) {
          throw deviceManagementError('DEVICE_REINSTALL_FORBIDDEN', 'forbidden', 'The install token and existing device must belong to the same account.');
        }
        installs.delete(key);
        return { clientId: existing.clientId, user: device.user, deviceCredential: existing.credential, unboundPrevious: false, reused: true, control: null };
      }
      const clientId = 'registered-mock-' + randomUUID();
      const deviceCredential = 'device-mock.' + randomBytes(32).toString('base64url');
      const device: Registration = { projectId, user: installation.principalId, lastSeen: now(), disconnected: false, client: {
        id: clientId, name: input.name ?? input.hostname ?? clientId, hostname: input.hostname ?? null, platforms: structuredClone(platforms),
        status: 'online', agentVersion: input.agentVersion, lastSeenAt: stamp(),
      } };
      installs.delete(key);
      credentials.set(fingerprint(deviceCredential), device);
      devices.set(clientId, device);
      return { clientId, user: device.user, deviceCredential, unboundPrevious: false, reused: false, control: null };
    },
    async reportHeartbeat(projectId, credential, input) {
      const device = authenticate(projectId, credential);
      if (input.agentVersion) device.client.agentVersion = input.agentVersion;
      note(device);
      return { serverTime: stamp(), nextHeartbeatSeconds: 30, refreshCapabilities: device.capabilityRevision === undefined };
    },
    async reportCapabilities(projectId, credential, revision, platforms) {
      const device = authenticate(projectId, credential);
      if (device.capabilityRevision === revision && JSON.stringify(device.client.platforms) !== JSON.stringify(platforms)) {
        throw deviceManagementError('DEVICE_CAPABILITY_REVISION_CONFLICT', 'conflict', 'Device capabilities changed without a new revision.');
      }
      device.capabilityRevision = revision;
      report(device, platforms);
      note(device);
      return { acceptedRevision: revision, serverTime: stamp() };
    },
    async resolveDevice(projectId, credential) {
      const device = authenticate(projectId, credential);
      return { clientId: device.client.id, principalId: device.user };
    },
    async reportCommandCapabilities(context, clientId, capabilities) {
      const owner = context.ownerId ?? context.principalId;
      for (const device of devices.values()) {
        if (device.projectId === context.projectId && device.client.id === clientId && device.user === owner) {
          device.client.commands = structuredClone(capabilities);
          note(device);
        }
      }
    },
    async listRegistered(context) {
      return [...devices.values()].filter(item => item.projectId === context.projectId && item.user === context.principalId)
        .map(item => ({ ...structuredClone(item.client), status: statusOf(item, now()) }));
    },
    async authorizeControl(projectId, clientId, credential) {
      const device = authenticate(projectId, credential);
      if (device.client.id !== clientId) throw authNeeded();
      return { clientId, user: device.user };
    },
    async updatePresence(projectId, clientId, connected) {
      const device = devices.get(clientId);
      if (!device || device.projectId !== projectId) throw missing();
      if (!connected) device.disconnected = true;
      else note(device);
    },
  };
}

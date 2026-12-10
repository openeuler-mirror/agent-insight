import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { CallContext } from '../../common/context/call-context';
import { registerTransactions } from '../../storage/runtime/operation-host';
import { defineStatement as statement } from '../../storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../storage/interfaces/transactional/session';
import { deviceManagementError } from '../device-management-input';
import type { DeviceCommandCapability } from '../device-management-service';
import { deviceCollectorInstallPrefix, type DeviceLifecycleService, type DevicePlatformReport, type DeviceRegistrationDraft, type ExistingDeviceIdentity } from '../device-lifecycle-service';

interface DeviceRow {
  client_id: string;
  owner_id: string;
  name: string;
  hostname: string | null;
  agent_version: string | null;
  platforms_json: string;
  capability_revision: string | null;
  command_capabilities_json: string | null;
  last_seen_at: Date | string;
  disconnected: boolean;
}

type Credential = { projectId: string; hash: string };
type Registration = { projectId: string; clientId: string; ownerId: string; hash: string; name: string;
  hostname?: string; agentVersion?: string; platforms: DevicePlatformReport; seenAt: string };
const credentialValues = (input: Credential) => [input.projectId, input.hash];
const ownerValues = ({ projectId, principalId }: CallContext) => [projectId, principalId];
const issue = statement<'write', Credential & { owner: string; expiresAt: string }, never>(
  'write', 'devices.issue-install-token', `INSERT INTO platform_device_install_tokens
  (project_id,token_hash,owner_id,expires_at) VALUES ($1,$2,$3,$4)`,
  input => [...credentialValues(input), input.owner, input.expiresAt], { utcParams: [4] },
);
const prune = statement<'write', CallContext & { now: string }, never>(
  'write', 'devices.remove-expired-install-tokens', `DELETE FROM platform_device_install_tokens WHERE project_id=$1
  AND owner_id=$2 AND expires_at<=$3`, input => [...ownerValues(input), input.now], { utcParams: [3] },
);
const consume = statement<'write', Credential & { now: string }, { owner_id: string }>(
  'write', 'devices.consume-install-token', `DELETE FROM platform_device_install_tokens WHERE project_id=$1
  AND token_hash=$2 AND expires_at>$3 RETURNING owner_id`, input => [...credentialValues(input), input.now], { utcParams: [3] },
);
const installOwner = statement<'read', Credential & { now: string }, { owner_id: string }>(
  'read', 'devices.install-token-owner', `SELECT owner_id FROM platform_device_install_tokens
  WHERE project_id=$1 AND token_hash=$2 AND expires_at>$3`, input => [...credentialValues(input), input.now], { utcParams: [3] },
);
const insert = statement<'write', Registration, never>(
  'write', 'devices.register', `INSERT INTO platform_registered_devices
  (project_id,client_id,owner_id,credential_hash,name,hostname,agent_version,platforms_json,last_seen_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, input => [input.projectId, input.clientId, input.ownerId, input.hash,
    input.name, input.hostname ?? null, input.agentVersion ?? null, JSON.stringify(input.platforms), input.seenAt], { utcParams: [9] },
);
const columns = 'client_id,owner_id,name,hostname,agent_version,platforms_json,capability_revision,command_capabilities_json,last_seen_at,disconnected';
const byCredential = `SELECT ${columns} FROM platform_registered_devices WHERE project_id=$1 AND credential_hash=$2`;
const lookup = statement<'read', Credential, DeviceRow>('read', 'devices.resolve', byCredential, credentialValues);
const lock = statement<'lock', Credential, DeviceRow>('lock', 'devices.lock', byCredential, credentialValues);
const list = statement<'read', CallContext, DeviceRow>('read', 'devices.list-owner',
  `SELECT ${columns} FROM platform_registered_devices WHERE project_id=$1 AND owner_id=$2 ORDER BY last_seen_at DESC, client_id`,
  ownerValues,
);
const heartbeat = statement<'write', Credential & { seenAt: string; agentVersion?: string }, never>(
  'write', 'devices.heartbeat', `UPDATE platform_registered_devices
  SET last_seen_at=$3,disconnected=false,agent_version=COALESCE($4,agent_version) WHERE project_id=$1 AND credential_hash=$2`,
  input => [...credentialValues(input), input.seenAt, input.agentVersion ?? null], { utcParams: [3] },
);
const capabilities = statement<'write', Credential & { revision: string; json: string; seenAt: string }, never>(
  'write', 'devices.capabilities', `UPDATE platform_registered_devices
  SET capability_revision=$3,platforms_json=$4,last_seen_at=$5,disconnected=false WHERE project_id=$1 AND credential_hash=$2`,
  input => [...credentialValues(input), input.revision, input.json, input.seenAt], { utcParams: [5] },
);
const commandCapabilities = statement<'write',
  { projectId: string; clientId: string; ownerId: string; json: string; seenAt: string }, never>(
  'write', 'devices.command-capabilities', `UPDATE platform_registered_devices
  SET command_capabilities_json=$4,last_seen_at=$5,disconnected=false
  WHERE project_id=$1 AND client_id=$2 AND owner_id=$3`,
  input => [input.projectId, input.clientId, input.ownerId, input.json, input.seenAt], { utcParams: [5] },
);
const presence = statement<'write', { projectId: string; clientId: string; connected: boolean; seenAt: string }, never>(
  'write', 'devices.connected', `UPDATE platform_registered_devices
  SET last_seen_at=CASE WHEN $3 THEN $4 ELSE last_seen_at END,disconnected=NOT $3 WHERE project_id=$1 AND client_id=$2`,
  input => [input.projectId, input.clientId, input.connected, input.seenAt], { utcParams: [4] },
);

const tokenHash = (secret: string) => createHash('sha256').update(secret).digest('hex');
const endpoint = (projectId: string): CallContext => ({ projectId, principalId: 'device-lifecycle', requestId: randomUUID() });
const credentialOf = (projectId: string, secret: string): Credential => ({ projectId, hash: tokenHash(secret) });
const noCredential = () => deviceManagementError('DEVICE_CREDENTIAL_REQUIRED', 'unauthenticated', 'Valid device credentials are required.');

export function createStoredDeviceLifecycle(runner: TransactionRunner<CallContext>, now = Date.now): DeviceLifecycleService {
  const operations = registerTransactions(runner, 'project', 'foundation.device-lifecycle');
  const runIssueInstallToken = operations.transaction('issue-install-token', async (session, context, installToken: string, expiresAt: string) => {
    await session.execute(prune, { ...context, now: stamp() });
    await session.execute(issue, { ...credentialOf(context.projectId, installToken), owner: context.principalId, expiresAt });
  });
  const runInstallTokenOwner = operations.snapshot('install-token-owner', async (session, context, token: string) => {
    const [owner] = await session.query(installOwner, { ...credentialOf(context.projectId, token), now: stamp() });
    return owner?.owner_id;
  });
  const runRegisterDevice = operations.transaction('register-device', async (
    session, context, token: string, deviceCredential: string, clientId: string,
    input: DeviceRegistrationDraft, platforms: DevicePlatformReport, existing?: ExistingDeviceIdentity,
  ) => {
    const { projectId } = context;
    const seenAt = stamp();
    const { rows: [owner] } = await session.execute(consume, { ...credentialOf(projectId, token), now: seenAt });
    if (!owner) throw deviceManagementError('DEVICE_INSTALL_TOKEN_INVALID', 'unauthenticated', 'The device install token is invalid or expired.');
    if (existing) {
      const registered = await lockDevice(session, credentialOf(projectId, existing.credential));
      if (registered.client_id !== existing.clientId || registered.owner_id !== owner.owner_id) {
        throw deviceManagementError('DEVICE_REINSTALL_FORBIDDEN', 'forbidden', 'The install token and existing device must belong to the same account.');
      }
      return owner.owner_id;
    }
    await session.execute(insert, { ...credentialOf(projectId, deviceCredential), clientId, ownerId: owner.owner_id,
      name: input.name ?? input.hostname ?? clientId, hostname: input.hostname, agentVersion: input.agentVersion, platforms, seenAt });
    return owner.owner_id;
  });
  const runReportHeartbeat = operations.transaction('report-heartbeat', async (session, context, credential: string, input: { agentVersion?: string; }) => {
    const key = credentialOf(context.projectId, credential);
    const row = await lockDevice(session, key);
    const serverTime = stamp();
    await session.execute(heartbeat, { ...key, seenAt: serverTime, agentVersion: input.agentVersion });
    return { serverTime, nextHeartbeatSeconds: 30, refreshCapabilities: !row.capability_revision };
  });
  const runReportCapabilities = operations.transaction('report-capabilities', async (
    session, context, credential: string, platforms: DevicePlatformReport, revision: string,
  ) => {
    const key = credentialOf(context.projectId, credential);
    const row = await lockDevice(session, key);
    const json = JSON.stringify(platforms);
    if (row.capability_revision === revision && row.platforms_json !== json) {
      throw deviceManagementError('DEVICE_CAPABILITY_REVISION_CONFLICT', 'conflict', 'Device capabilities changed without a new revision.');
    }
    const serverTime = stamp();
    await session.execute(capabilities, { ...key, json, revision, seenAt: serverTime });
    return { acceptedRevision: revision, serverTime };
  });
  const runReportCommandCapabilities = operations.transaction('report-command-capabilities', async (
    session, context, clientId: string, capabilities: readonly DeviceCommandCapability[],
  ) => {
    const ownerId = (context as CallContext & { ownerId?: string }).ownerId ?? context.principalId;
    await session.execute(commandCapabilities, { projectId: context.projectId, clientId, ownerId,
      json: JSON.stringify(capabilities), seenAt: stamp() });
  });
  const runResolveDevice = operations.snapshot('resolve-device', async (session, context, credential: string) => {
    const row = await readDevice(session, credentialOf(context.projectId, credential));
    return { clientId: row.client_id, principalId: row.owner_id };
  });
  const runListRegistered = operations.snapshot('list-registered', async (session, context) => (await session.query(list, context)).map(row => {
    const seen = new Date(row.last_seen_at);
    return { id: row.client_id, name: row.name, hostname: row.hostname, agentVersion: row.agent_version ?? undefined,
      status: !row.disconnected && now() - seen.getTime() < 90_000 ? 'online' as const : 'offline' as const,
      lastSeenAt: seen.toISOString(), platforms: JSON.parse(row.platforms_json) as DevicePlatformReport,
      commands: row.command_capabilities_json ? JSON.parse(row.command_capabilities_json) as DeviceCommandCapability[] : [] };
  }));
  const runAuthorizeControl = operations.snapshot('authorize-control', async (session, context, credential: string, clientId: string) => {
    const row = await readDevice(session, credentialOf(context.projectId, credential));
    if (row.client_id !== clientId) throw noCredential();
    return { clientId, user: row.owner_id };
  });
  const runUpdatePresence = operations.transaction('update-presence', async (session, context, clientId: string, connected: boolean) => {
    const write = await session.execute(presence, { projectId: context.projectId, clientId, connected, seenAt: stamp() });
    if (!write.affectedRows) throw deviceManagementError('DEVICE_REGISTRATION_NOT_FOUND', 'not-found', 'Device registration not found.');
  });

  const stamp = () => new Date(now()).toISOString();
  async function readDevice(session: ReadSession, key: Credential) {
    const [row] = await session.query(lookup, key);
    if (!row) throw noCredential();
    return row;
  }
  async function lockDevice(session: WriteSession, key: Credential) {
    const [row] = await session.lockRows(lock, key, 'exclusive');
    if (!row) throw noCredential();
    return row;
  }
  return {
    async issueInstallToken(context, _platform, options) {
      const installToken = (options?.installCollectors ? deviceCollectorInstallPrefix : 'device-install.') + randomBytes(32).toString('base64url');
      const expiresAt = new Date(now() + 600_000).toISOString();
      await runIssueInstallToken(context, installToken, expiresAt);
      return { installToken, expiresAt };
    },
    resolveInstallTokenOwner: (projectId, token) => runInstallTokenOwner(endpoint(projectId), token),
    async registerDevice(projectId, token, input, platforms, existing) {
      const clientId = existing?.clientId ?? randomUUID();
      const deviceCredential = existing?.credential ?? 'device.' + randomBytes(32).toString('base64url');
      const user = await runRegisterDevice(endpoint(projectId), token, deviceCredential, clientId, input, platforms, existing);
      return { clientId, user, deviceCredential, unboundPrevious: false, reused: !!existing, control: null };
    },
    reportHeartbeat(projectId, credential, input) {
      return runReportHeartbeat(endpoint(projectId), credential, input);
    },
    reportCapabilities(projectId, credential, revision, platforms) {
      return runReportCapabilities(endpoint(projectId), credential, platforms, revision);
    },
    resolveDevice: (projectId, credential) => runResolveDevice(endpoint(projectId), credential),
    reportCommandCapabilities: (context, clientId, capabilities) =>
      runReportCommandCapabilities(context, clientId, capabilities),
    listRegistered: context => runListRegistered(context),
    authorizeControl: (projectId, clientId, credential) => runAuthorizeControl(endpoint(projectId), credential, clientId),
    updatePresence: (projectId, clientId, connected) => runUpdatePresence(endpoint(projectId), clientId, connected),
  };
}

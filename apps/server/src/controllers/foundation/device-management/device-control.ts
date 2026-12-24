import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../../../../../packages/core/foundation/common/context/call-context';
import { deviceManagementError, rasPlatform } from '../../../../../../packages/core/foundation/device-management/device-management-input';
import type { DeviceLifecycleService } from '../../../../../../packages/core/foundation/device-management/device-lifecycle-service';
import type { DeviceManagementService } from '../../../../../../packages/core/foundation/device-management/device-management-service';
import type { ObservationRasService } from '../../../../../../packages/core/observation/interfaces/observation-ras-service';
import { parseDevicePlatforms } from './device-lifecycle';
import { parseRasEvent } from '../../observation/observation-ingest';

type DeviceContext = WorkspaceContext & { readonly ownerId?: string };
const version = '1';
const maximumRasEvents = 32;
const maximumControlBytes = 128 * 1024;
const configRefPattern = /^[A-Za-z0-9_-]{1,128}$/;
const checksumPattern = /^sha256:[a-f0-9]{64}$/;
const configVersionPattern = /^[A-Za-z0-9@._-]{1,256}$/;
const invalid = () => deviceManagementError('DEVICE_CONTROL_INVALID', 'invalid-input', 'Invalid device control payload.');
const forbidden = () => deviceManagementError('DEVICE_CONTROL_FORBIDDEN', 'forbidden', 'A registered device is required.');

function own(context: DeviceContext, clientId: string): WorkspaceContext {
  if (!context.ownerId || context.principalId !== 'device:' + clientId) throw forbidden();
  return { ...context, principalId: context.ownerId };
}

function getToken(authorization?: string) {
  const token = /^Bearer ([^\s]+)$/i.exec(authorization ?? '')?.[1];
  if (!token) throw forbidden();
  return token;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalid();
  return value;
}

export function createDeviceControl({ lifecycle, config, recordEvents }: {
  lifecycle: Pick<DeviceLifecycleService, 'reportHeartbeat' | 'reportCapabilities'>;
  config: DeviceManagementService;
  recordEvents: ObservationRasService['recordEvents'];
}) {
  return {
    operations: [{ operation: 'device.heartbeat', version, subscribes: 'ras.config',
      async handle(context: DeviceContext, clientId: string, payload: unknown, authorization?: string) {
        const owner = own(context, clientId);
        const input = object(payload);
        const agentVersion = input.agentVersion === undefined ? undefined : text(input.agentVersion, /^[^\x00-\x1f\x7f]{1,256}$/);
        if (input.includePending !== undefined && typeof input.includePending !== 'boolean') throw invalid();
        const pulse = await lifecycle.reportHeartbeat(context.projectId, getToken(authorization), { agentVersion });
        return input.includePending ? { ...pulse, pendingConfigs: await config.pendingConfigs?.(owner, clientId) ?? [] } : pulse;
      } }, { operation: 'device.capabilities', version,
      async handle(context: DeviceContext, clientId: string, payload: unknown, authorization?: string) {
        own(context, clientId);
        const input = object(payload);
        const revision = text(input.revision, /^[A-Za-z0-9._-]{1,256}$/);
        if (Buffer.byteLength(JSON.stringify(input)) > maximumControlBytes) throw invalid();
        return lifecycle.reportCapabilities(context.projectId, getToken(authorization), revision, parseDevicePlatforms(input.platforms));
      } }, { operation: 'ras.config.ack', version,
      async handle(context: DeviceContext, clientId: string, payload: unknown) {
        const owner = own(context, clientId);
        const input = object(payload);
        const status = input.status;
        if (status !== 'written' && status !== 'loaded') throw invalid();
        return config.recordConfigLoad(owner, clientId, rasPlatform(input.platform), {
          status, configVersion: text(input.configVersion, configVersionPattern), configRef: text(input.configRef, configRefPattern),
          checksum: text(input.checksum, checksumPattern),
        });
      } }, { operation: 'ras.events', version,
      async handle(context: DeviceContext, clientId: string, payload: unknown) {
        const owner = own(context, clientId);
        const { events } = object(payload);
        if (!Array.isArray(events) || !events.length || events.length > maximumRasEvents ||
            Buffer.byteLength(JSON.stringify(events)) > maximumControlBytes) throw invalid();
        const inputs = events.map(value => {
          const event = parseRasEvent(value);
          if (event.deliveryId.length > 512 || event.taskId.length > 512) throw invalid();
          // Delivery keys cannot be reserved by another registered device, even for the same task ID.
          const deliveryId = 'device-' + createHash('sha256').update(JSON.stringify([clientId, event.deliveryId])).digest('hex');
          const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
            ? event.payload : event.payload === undefined ? {} : { data: event.payload };
          return { ...event, deliveryId, payload: { ...payload, client_id: clientId } };
        });
        return recordEvents(owner, inputs);
      } }],
    publishers: [{ operation: 'ras.config', version,
      async readyClients(context: WorkspaceContext, candidates: readonly { clientId: string; context: DeviceContext }[]) {
        const owners = candidates.flatMap(({ clientId, context }) => context.ownerId ? [{ clientId, ownerId: context.ownerId }] : []);
        return config.pendingClients ? config.pendingClients(context, owners) : owners.map(owner => owner.clientId);
      },
      async messages(context: DeviceContext, clientId: string) {
        const owner = own(context, clientId);
        const snapshots = await config.pendingSnapshots?.(owner, clientId) ?? [];
        return snapshots.flatMap(snapshot => snapshot.clientId === clientId && Buffer.byteLength(JSON.stringify(snapshot)) <= maximumControlBytes
          ? [{ id: snapshot.configRef, payload: snapshot }] : []);
      } }],
  };
}

import { deviceManagementError, deviceRevision } from '../../../../../../../packages/core/foundation/device-management/device-management-input';
import type { PlatformClientQuery } from '../../../../../../../packages/core/foundation/device-management/device-management-service';

export function parseDeviceQuery(params: URLSearchParams): PlatformClientQuery {
  const page = deviceRevision(params.get('page') ?? '1');
  const pageSize = deviceRevision(params.get('pageSize') ?? '20');
  const status = params.get('status') || undefined;
  if (page < 1 || pageSize < 1 || pageSize > 100 || (status !== undefined &&
      status !== 'online' && status !== 'offline' && status !== 'unbound')) throw deviceManagementError('DEVICE_MANAGEMENT_INVALID', 'invalid-input', 'Invalid device configuration request.');
  return { page, pageSize, status, keyword: params.get('keyword')?.trim() };
}

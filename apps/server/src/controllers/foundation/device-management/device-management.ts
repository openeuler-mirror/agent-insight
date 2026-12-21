import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  deviceRevision, parseClientId, parseRasSave, parseRasSync, rasPlatform,
} from '../../../../../../packages/core/foundation/device-management/device-management-input';
import type { DeviceManagementService } from '../../../../../../packages/core/foundation/device-management/device-management-service';
import { parseDeviceQuery } from '../../../http/modules/foundation/device-management/device-query';
import { json, readJsonBody, type ProjectRequest } from '../../../http/shared/project-request';

export function createDeviceManagementController(
  service: DeviceManagementService, authorize: ProjectRequest, projectId: string, maxBytes: number,
) {
  const listPath = '/v1/platform/reliability/clients';
  const schemaPattern = /^\/v1\/platform\/reliability\/config-schemas\/([^/]+)$/;
  const configPattern = /^\/v1\/platform\/reliability\/clients\/([^/]+)\/config(\/sync)?$/;

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const schema = schemaPattern.exec(url.pathname);
    const config = configPattern.exec(url.pathname);
    const method = req.method;
    if (method === 'GET' && (url.pathname === listPath || schema)) {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, schema ? await service.readSchema(context, rasPlatform(schema[1])) : await service.listClients(context, parseDeviceQuery(url.searchParams)));
      return true;
    }
    if (!config || (config[2] ? method !== 'POST' : method !== 'GET' && method !== 'PUT' && method !== 'DELETE')) return false;
    const context = await authorize(req, projectId, requestId);
    const id = parseClientId(config[1]);
    const platform = rasPlatform(url.searchParams.get('platform'));
    if (method === 'GET') json(res, 200, await service.readConfig(context, id, platform));
    else if (method === 'DELETE') json(res, 200, await service.resetConfig(context, id, platform, deviceRevision(url.searchParams.get('expectedRevision'))));
    else {
      const body = await readJsonBody(req, maxBytes, 'DEVICE_MANAGEMENT');
      json(res, 200, method === 'PUT' ? await service.saveConfig(context, id, platform, parseRasSave(body)) :
        await service.syncConfig(context, id, platform, parseRasSync(body)));
    }
    return true;
  };
}

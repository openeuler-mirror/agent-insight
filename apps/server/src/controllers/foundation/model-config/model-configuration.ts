import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseConnectionTest, parseModelPrices, parseModelSettingsChange,
} from '../../../../../../packages/core/foundation/model-config/model-configuration-input';
import type { ModelConfigurationService } from '../../../../../../packages/core/foundation/model-config/model-configuration-service';
import { json, readJsonBody, type ProjectRequest } from '../../../http/shared/project-request';

export function createModelConfigurationController(
  service: ModelConfigurationService, authorize: ProjectRequest, defaultProject: string, maxBytes: number,
) {
  const pricingPath = '/v1/platform/modelconfig/pricing';
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const pricing = url.pathname === pricingPath;
    const settings = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/platform\/model-config(\/test)?$/.exec(url.pathname);
    const method = req.method;
    if (pricing ? method !== 'GET' && method !== 'PUT' : !settings || (method !== 'POST' && (method !== 'GET' || settings[2]))) {
      return false;
    }
    const context = await authorize(req, settings?.[1] ?? defaultProject, requestId);
    if (method === 'GET') {
      const view = url.searchParams.get('view') === 'registry' ? 'registry' : undefined;
      json(res, 200, pricing ? await service.readPricing(context) : await service.readSettings(context, view));
    } else {
      const body = await readJsonBody(req, maxBytes, 'MODEL_CONFIGURATION');
      if (pricing) json(res, 200, await service.replacePricing(context, parseModelPrices(body)));
      else if (settings?.[2]) json(res, 200, await service.testConnection(context, parseConnectionTest(body)));
      else json(res, 200, await service.updateSettings(context, parseModelSettingsChange(body)));
    }
    return true;
  };
}

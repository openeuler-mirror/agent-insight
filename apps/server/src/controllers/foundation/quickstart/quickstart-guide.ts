import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApplicationError } from '../../../../../../packages/core/foundation/common/errors/runtime';
import { invalidQuickstartUpdate, parseQuickstartUpdate } from '../../../../../../packages/core/foundation/quickstart/quickstart-guide-input';
import type { QuickstartGuideService } from '../../../../../../packages/core/foundation/quickstart/quickstart-guide-service';
import { json, readJsonPayload, type ProjectRequest } from '../../../http/shared/project-request';

export function createQuickstartGuideController(service: QuickstartGuideService, authorize: ProjectRequest, projectId: string, maxBodyBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    if (url.pathname !== '/v1/platform/guide' || (req.method !== 'GET' && req.method !== 'POST')) return false;
    const context = await authorize(req, projectId, requestId);
    if (req.method === 'GET') {
      json(res, 200, await service.readProgress(context));
      return true;
    }
    const bytes = await readJsonPayload(req, maxBodyBytes, {
      unsupportedMedia: () => new ApplicationError({
        code: 'QUICKSTART_GUIDE_MEDIA_UNSUPPORTED', category: 'unsupported-media', safeMessage: 'Provide a JSON request body.', retryable: false,
      }),
      tooLarge: () => new ApplicationError({
        code: 'QUICKSTART_GUIDE_PAYLOAD_TOO_LARGE', category: 'payload-too-large', safeMessage: 'Quick start request exceeds the size limit.', retryable: false,
      }),
    });
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw invalidQuickstartUpdate();
    }
    json(res, 200, await service.updateProgress(context, parseQuickstartUpdate(payload)));
    return true;
  };
}

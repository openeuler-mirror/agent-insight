import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AgentEvaluationVersionService } from '../../../../../packages/core/evaluation/interfaces/agent-evaluation-version-service';
import { requestObject, requestText } from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import { json, readJsonBody, type ProjectRequest } from '../../http/shared/project-request';

export function createAgentEvaluationVersionsController(service: AgentEvaluationVersionService, authorize: ProjectRequest) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL, requestId: string) => {
    const route = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/evaluation\/agent-versions$/.exec(url.pathname);
    if (!route || (request.method !== 'GET' && request.method !== 'POST')) return false;
    const context = await authorize(request, route[1], requestId);
    if (request.method === 'GET') {
      const platform = url.searchParams.get('platform') ?? '';
      const agentName = url.searchParams.get('agentName') ?? '';
      json(response, 200, await service.listVersions(context, { platform, agentName }));
    } else {
      const body = requestObject(await readJsonBody(request, 32 * 1024, 'AGENT_EVALUATION_VERSION'),
        ['platform', 'agentName', 'note', 'externalVersion']);
      const { platform, agentName, note, externalVersion } = body;
      const key = requestText(request.headers['idempotency-key'], 128);
      json(response, 201, await service.registerVersion(context, {
        platform: requestText(platform, 100), agentName: requestText(agentName, 200), note: requestText(note, 2000),
        externalVersion: externalVersion === undefined || externalVersion === '' ? undefined : requestText(externalVersion, 200),
      }, key));
    }
    return true;
  };
}

import { createUiError } from '../../i18n/client-message';
import { readServerEvents } from './event-stream';
import { requestResponse } from './json-request';
import { ApiRequestError, type ApiError } from '../errors/api-request';

export interface DiagnosisQuestion {
  executionId: string;
  sessionId?: string;
  message: string;
  spanIds?: string[];
}

const interruption = () => createUiError('web.errors.diagnosis-conversation.streamInterrupted', 'WEB_DIAGNOSIS_STREAM_INTERRUPTED');

function decodePayload(data: string): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(data);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {}
  throw createUiError("web.errors.diagnosisConversation.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

export function createDiagnosisConversationApi(transport: typeof fetch = fetch) {
  return {
    async ask(projectId: string, question: DiagnosisQuestion, key: string, onText: (text: string) => void, signal?: AbortSignal) {
      const response = await requestResponse(transport,
        `/v1/projects/${encodeURIComponent(projectId)}/diagnosis/streams`, signal, {
          method: 'POST', body: JSON.stringify(question),
          headers: { 'content-type': 'application/json', accept: 'text/event-stream', 'idempotency-key': key },
        });
      let receivedText = false;
      for await (const { event, data } of readServerEvents(response, interruption().message, signal)) {
        if (event !== 'text' && event !== 'done' && event !== 'error') continue;
        const body = decodePayload(data);
        if (event === 'text' && typeof body.delta === 'string' && body.delta) {
          onText(body.delta);
          receivedText = true;
        } else if (event === 'done') {
          if (typeof body.sessionId !== 'string' || !body.sessionId) throw createUiError("web.errors.diagnosisConversation.apiResponseError.2", "WEB_API_RESPONSE_ERROR");
          if (!receivedText && typeof body.output === 'string') onText(body.output);
          return body.sessionId;
        } else if (event === 'error') {
          if (typeof body.code === 'string' && typeof body.message === 'string' &&
              typeof body.error_id === 'string' && typeof body.request_id === 'string' && typeof body.retryable === 'boolean') {
            throw new ApiRequestError(500, body as unknown as ApiError);
          }
          throw createUiError("web.errors.diagnosisConversation.diagnosisFailed", "WEB_DIAGNOSIS_FAILED");
        }
      }
      throw interruption();
    },
  };
}

import { createUiError } from '../../../i18n/client-message';
export async function* readServerEvents(response: Response, interruption: string, signal?: AbortSignal) {
  if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw createUiError("web.errors.eventStream.apiResponseError", "WEB_API_RESPONSE_ERROR");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const next = await reader.read().catch(error => {
        if (signal?.aborted) throw error;
        throw new Error(interruption);
      });
      if (next.done) return;
      buffer += decoder.decode(next.value, { stream: true });
      let separator = /\r?\n\r?\n/.exec(buffer);
      while (separator) {
        if (separator.index > 2_000_000) throw createUiError("web.errors.eventStream.apiResponseError.2", "WEB_API_RESPONSE_ERROR");
        const lines = buffer.slice(0, separator.index).split(/\r?\n/);
        buffer = buffer.slice(separator.index + separator[0].length);
        separator = /\r?\n\r?\n/.exec(buffer);
        const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || 'message';
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (data) yield { event, data };
      }
      if (buffer.length > 2_000_000) throw createUiError("web.errors.eventStream.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

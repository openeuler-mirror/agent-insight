import type { CallContext } from '../../common/context/call-context';
import { modelConfigError } from '../model-configuration-input';

const endpoint = 'https://api.tavily.com/search';
const maxBytes = 128 * 1024;

export function createTavilySearch(transport: typeof fetch = fetch) {
  return async (context: CallContext, query: string, key: string) => {
    const deadline = AbortSignal.timeout(12_000);
    try {
      const response = await transport(endpoint, {
        method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        signal: context.signal ? AbortSignal.any([context.signal, deadline]) : deadline,
        body: JSON.stringify({ query, search_depth: 'basic', max_results: 4, include_raw_content: false }),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error('Tavily did not return success');
      }
      const chunks: Uint8Array[] = [];
      const reader = response.body.getReader();
      let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel(); throw new Error('Search response exceeds size limit'); }
        chunks.push(value);
      }
      const data: { results?: { title?: unknown; url?: unknown; content?: unknown }[] } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!Array.isArray(data.results)) throw new Error('Unrecognized Tavily response');
      return data.results.slice(0, 4).flatMap(item => {
        if (typeof item?.url !== 'string' || item.url.length > 2048 || !URL.canParse(item.url) ||
            typeof item.title !== 'string' || typeof item.content !== 'string') return [];
        const target = new URL(item.url);
        if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) return [];
        return [{ title: item.title.slice(0, 256), url: target.href, content: item.content.slice(0, 800) }];
      });
    } catch (error) {
      if (context.signal?.aborted) throw error;
      throw modelConfigError('MODEL_WEB_SEARCH_FAILED', 'upstream-failure', 'The configured web search did not return a valid response.');
    }
  };
}

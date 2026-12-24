/** Resolve the Web server's upstream at request time so builds are portable. */
export function getApiUrl(): URL {
  const value = process.env.AGENT_INSIGHT_API_URL?.trim() || 'http://127.0.0.1:4310';
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')
    || url.username || url.password || url.search || url.hash) {
    throw new Error('AGENT_INSIGHT_API_URL must be an HTTP(S) URL without credentials, query or fragment');
  }
  return url;
}

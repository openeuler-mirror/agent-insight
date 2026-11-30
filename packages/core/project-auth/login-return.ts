const site = 'https://platform.invalid';

export function safeLoginReturnPath(value?: string): string {
  const fallback = '/trace';
  if (!value?.startsWith('/') || value.startsWith('//') || value.length > 2048 || /[\\\x00-\x1f\x7f]/.test(value)) return fallback;
  try {
    const url = new URL(value, site);
    if (url.origin !== site || /%(?:25|2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(url.pathname)) return fallback;
    if (/^\/(?:login|session|v1|config\/password)(?:\/|$)/i.test(decodeURIComponent(url.pathname))) return fallback;
    return url.pathname + url.search + url.hash;
  } catch { return fallback; }
}

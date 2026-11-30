import { createTranslator, resolveLocale, type TranslationValues } from './messages';

export function clientMessage(key: string, values?: TranslationValues) {
  const language = typeof document === 'undefined' ? undefined : document.documentElement.lang;
  return createTranslator(resolveLocale(language))(key, values);
}

let reportedAt = -1;
let reportedCount = 0;
function reportClientError(code: string | undefined) {
  if (typeof window === 'undefined' || !code || !/^WEB_[A-Z0-9_]{1,96}$/.test(code)) return;
  const minute = Math.floor(Date.now() / 60_000);
  if (reportedAt !== minute) { reportedAt = minute; reportedCount = 0; }
  if (reportedCount >= 20 || !globalThis.crypto?.getRandomValues) return;
  const parts = Array.from(crypto.getRandomValues(new Uint16Array(8)), number => number.toString(16).padStart(4, '0'));
  const errorId = [parts[0] + parts[1], parts[2], parts[3], parts[4], parts[5] + parts[6] + parts[7]].join('-');
  reportedCount++;
  void fetch('/client-errors', {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, errorId }),
  }).catch(() => {});
  return errorId;
}

class UiError extends Error {
  readonly errorId?: string;
  constructor(readonly key: string, readonly code?: string, readonly values?: TranslationValues) {
    const message = clientMessage(key, values);
    const errorId = reportClientError(code);
    super([message, code, errorId].filter(Boolean).join(' · '));
    this.errorId = errorId;
  }

  localizedMessage() {
    const message = clientMessage(this.key, this.values);
    return [message, this.code, this.errorId].filter(Boolean).join(' · ');
  }
}

export function createUiError(key: string, code?: string, values?: TranslationValues): Error {
  return new UiError(key, code, values);
}

const formattedErrors = new WeakMap<Error, string>();
export function getUiErrorMessage(error: unknown) {
  if (error instanceof UiError) return error.localizedMessage();
  if (!(error instanceof Error)) return;
  const code = / · (WEB_[A-Z0-9_]+)$/.exec(error.message)?.[1];
  if (!code) return;
  const existing = formattedErrors.get(error);
  if (existing) return existing;
  const id = reportClientError(code);
  const message = id ? error.message + ' · ' + id : error.message;
  formattedErrors.set(error, message);
  return message;
}

import type { LogRedactor, LogValue } from './redaction';

const textFields = ['operation', 'component', 'status', 'traceId', 'batchId', 'receiptId', 'analyzerKey', 'analyzerVersion', 'stageId', 'modelRevision', 'model', 'finishReason', 'result'] as const;
const numberFields = ['attempt', 'count', 'sizeBytes', 'durationMs', 'httpStatus', 'inputTokens', 'outputTokens', 'toolCount', 'requestBytes', 'reasoningTokens', 'totalTokens', 'maxOutputTokens'] as const;
const identifier = /^[\w.:/@-]{1,128}$/u;

function field(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function describeError(error: unknown, depth: number): Record<string, LogValue> {
  if (!(error instanceof Error)) return { name: 'NonError', valueType: typeof error };
  const name = typeof error.name === 'string' && identifier.test(error.name) ? error.name : 'Error';
  const description: Record<string, LogValue> = { name };
  const definition = field(error, 'definition');
  const code = field(error, 'code') ?? (definition && typeof definition === 'object' ? field(definition, 'code') : undefined);
  if (typeof code === 'string' && identifier.test(code)) description.code = code;
  if (typeof code === 'number' && Number.isSafeInteger(code)) description.code = code;

  // Keep code locations while skipping exception messages and query or payload text.
  const heading = error.message ? `${error.name}: ${error.message}` : error.name;
  const stack = error.stack?.startsWith(`${heading}\n`)
    ? error.stack.slice(heading.length + 1).split('\n').filter((line) => /^\s+at [^\r\n]+:\d+:\d+\)?$/u.test(line))
    : undefined;
  if (stack?.length) description.stack = stack.slice(0, 8).map((line) => line.trim().slice(0, 250));
  const cause = field(error, 'cause');
  if (cause !== undefined && depth < 2) description.cause = describeError(cause, depth + 1);
  return description;
}

export function createLogRedactor(): LogRedactor {
  return {
    redact(value) {
      if (typeof value !== 'object' || value === null) return {};
      const details: Record<string, LogValue> = {};
      for (const key of textFields) {
        const item = field(value, key);
        if (typeof item === 'string' && identifier.test(item)) details[key] = item;
      }
      for (const key of numberFields) {
        const item = field(value, key);
        if (typeof item === 'number' && Number.isFinite(item)) details[key] = item;
      }
      const error = field(value, 'error');
      if (error !== undefined) {
        try {
          Object.assign(details, describeError(error, 0));
        } catch {
          details.name = 'Error';
        }
      }
      return details;
    },
  };
}

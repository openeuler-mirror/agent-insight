import { createHash } from 'node:crypto';

export function traceRevision(receiptIds: readonly string[], masked: readonly string[]) {
  return createHash('sha256').update(JSON.stringify(masked.length ? [receiptIds, [...masked].sort()] : receiptIds)).digest('hex');
}

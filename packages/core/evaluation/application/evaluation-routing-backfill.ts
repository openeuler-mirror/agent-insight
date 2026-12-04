import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { BackfillRoutingRequest, RoutingBackfill } from '../interfaces/evaluation-configuration-service';
import { requestError } from '../validation/evaluation-request-input';

type RoutingResult = RoutingBackfill['results'][number];
export type RoutingCandidate = { id: string; query: string; owner: string; json: string };
export type RoutingUpdate = { candidate: RoutingCandidate; result: RoutingResult };
export interface RoutingBackfillRepository {
  claim(context: WorkspaceContext, key: string, digest: string, leaseMs: number):
    Promise<{ token: string } | { result: RoutingBackfill }>;
  renew(context: WorkspaceContext, key: string, token: string, leaseMs: number): Promise<boolean>;
  abandon(context: WorkspaceContext, key: string, token: string): Promise<void>;
  candidates(context: WorkspaceContext, options: BackfillRoutingRequest):
    Promise<{ count: number; items: readonly RoutingCandidate[] }>;
  finish(context: WorkspaceContext, key: string, token: string, count: number, rows: readonly RoutingUpdate[],
    conflict: () => ApiError): Promise<RoutingBackfill>;
}

export interface RoutingBackfillOptions {
  readonly completeText: (context: WorkspaceContext, prompt: string) => Promise<string | undefined>;
  readonly canBackfillAll: (context: WorkspaceContext) => boolean;
  readonly leaseMs: number;
}

export const backfillInProgress = () => new ApplicationError({ code: 'EVALUATION_CONFIG_BACKFILL_IN_PROGRESS', category: 'conflict',
  safeMessage: 'Routing backfill is in progress. Retry using the same idempotency key.', retryable: true });
export const modelRequired = () => requestError('EVALUATION_CONFIG_MODEL_REQUIRED', 'unavailable',
  'Configure an evaluation model to extract criteria or backfill routing.');
const invalidModel = () => requestError('EVALUATION_CONFIG_ROUTING_MODEL_INVALID', 'upstream-failure',
  'The evaluation model did not provide a routing intent and anchors.');

export function routingSignaturePrompt(query: string) {
  return 'Extract a routing signature for Skill benchmark matching from this query: ' + JSON.stringify(query) +
    '\nReturn only JSON with intent (a concise canonical intent) and anchors (4–8 short technical phrases). ' +
    'Use the query language and keep terms and constraints that change routing. Exclude incidental scenario wording.';
}

export function parseRoutingSignature(response: string) {
  const raw = response.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
  let value: unknown;
  try { value = JSON.parse(fenced?.[1] ?? raw); } catch { throw invalidModel(); }
  if (!value || typeof value !== 'object' || !('intent' in value) || typeof value.intent !== 'string' ||
    !('anchors' in value) || !Array.isArray(value.anchors)) throw invalidModel();
  const intent = value.intent.trim();
  const unique = new Map<string, string>();
  for (const item of value.anchors) {
    if (typeof item !== 'string') continue;
    const anchor = item.trim();
    const normalized = anchor.toLowerCase().replace(/[\p{P}\s]+/gu, '');
    if (normalized && !anchor.includes('\0') && anchor.length <= 256 && !unique.has(normalized)) unique.set(normalized, anchor);
  }
  const anchors = [...unique.values()].slice(0, 8);
  if (!intent || intent.includes('\0') || intent.length > 1000 || !anchors.length) throw invalidModel();
  return { intent, anchors };
}

export function createRoutingBackfill(records: RoutingBackfillRepository, reporter: ErrorReporter, options: RoutingBackfillOptions) {
  return async (context: WorkspaceContext, key: string, input: BackfillRoutingRequest): Promise<RoutingBackfill> => {
    if (input.allUsers && !options.canBackfillAll(context)) {
      throw requestError('EVALUATION_CONFIG_BACKFILL_FORBIDDEN', 'forbidden', 'Administrator permission is required to backfill other accounts.');
    }
    const { limit, concurrency, includeCompleted, allUsers } = input;
    const digest = createHash('sha256').update(JSON.stringify([limit, concurrency, includeCompleted, allUsers])).digest('hex');
    const owner = await records.claim(context, key, digest, options.leaseMs);
    if ('result' in owner) return owner.result;
    const { token } = owner;
    const controller = new AbortController();
    const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
    let renewal: Promise<void> | undefined;
    const heartbeat = setInterval(() => {
      if (renewal || signal.aborted) return;
      renewal = records.renew(context, key, token, options.leaseMs).then(ok => {
        if (!ok) controller.abort();
      }).catch(() => controller.abort()).finally(() => { renewal = undefined; });
    }, Math.max(50, Math.floor(options.leaseMs / 3)));
    heartbeat.unref();
    const report = (error: unknown) => reporter.capture(error, { module: 'evaluation', requestId: context.requestId }).response;
    try {
      const { count, items } = await records.candidates(context, input);
      const rows: RoutingUpdate[] = [];
      let next = 0;
      async function work() {
        while (next < items.length && !signal.aborted) {
          const index = next++;
          const candidate = items[index];
          const { id, query } = candidate;
          try {
            const text = await options.completeText({ ...context, signal }, routingSignaturePrompt(query));
            if (text === undefined) throw modelRequired();
            rows[index] = { candidate, result: { id, query, status: 'updated', ...parseRoutingSignature(text) } };
          } catch (error) {
            if (error instanceof ApplicationError && error.definition.code === 'EVALUATION_CONFIG_MODEL_REQUIRED') {
              controller.abort();
              throw error;
            }
            rows[index] = { candidate, result: { id, query, status: 'failed', error: report(error) } };
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, work));
      if (signal.aborted) throw backfillInProgress();
      return await records.finish(context, key, token, count, rows, () => report(requestError('EVALUATION_CONFIG_BACKFILL_STALE', 'conflict',
        'The evaluation configuration was changed during routing backfill. Start another backfill for the updated configuration.')));
    } catch (error) {
      await records.abandon(context, key, token).catch(report);
      throw error;
    } finally {
      clearInterval(heartbeat);
      await renewal;
    }
  };
}

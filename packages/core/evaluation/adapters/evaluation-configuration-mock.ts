import { randomUUID } from 'node:crypto';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { CallContext } from '../../foundation/common/context/call-context';
import { evaluationOperationKey, requestError } from '../validation/evaluation-request-input';
import type { EvaluationConfiguration, EvaluationConfigurationDraft, EvaluationConfigurationService, RoutingBackfill } from '../interfaces/evaluation-configuration-service';

interface StoredConfiguration {
  configuration: EvaluationConfiguration;
  readonly draft: EvaluationConfigurationDraft;
  readyAt: number;
}

interface Owner {
  readonly records: Map<string, StoredConfiguration>;
  readonly mutations: Map<string, { readonly digest: string; readonly result: unknown }>;
}

function extract(draft: EvaluationConfigurationDraft, id: string) {
  const rows = draft.keyActions ?? (draft.documentContent ?? draft.standardAnswer ?? '')
    .split(/\n+/u).map(line => line.replace(/^(?:\s*(?:[-#*]|\d+\.))+\s*/u, '').trim()).filter(Boolean)
    .slice(0, 20).map(content => ({ content, weight: 1 }));
  return rows.map((point, index) => ({ ...point, id: id + '-' + index, controlFlowType: 'linear' as const }));
}

function error(context: CallContext, code: string, message: string) {
  return { code, message, retryable: false, request_id: context.requestId, error_id: randomUUID() };
}

export function createEvaluationConfigurationMock({ now = Date.now, reporter }: {
  now?: () => number; reporter?: ErrorReporter;
} = {}): EvaluationConfigurationService {
  const owners = new Map<string, Owner>();
  function owner(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let state = owners.get(key);
    if (!state) {
      state = { records: new Map(), mutations: new Map() };
      owners.set(key, state);
    }
    return state;
  }

  function once<T>(context: CallContext, op: string, key: string, input: unknown, work: () => T): T {
    evaluationOperationKey(key);
    const records = owner(context).mutations;
    const scopedKey = JSON.stringify([op, key]);
    const fingerprint = JSON.stringify(input);
    const previous = records.get(scopedKey);
    if (previous) {
      if (previous.digest !== fingerprint) throw requestError('EVALUATION_CONFIG_OPERATION_CONFLICT', 'conflict', '幂等键已用于不同的评测配置请求。');
      return structuredClone(previous.result) as T;
    }
    const output = work();
    records.set(scopedKey, { digest: fingerprint, result: structuredClone(output) });
    return output;
  }

  function initial(draft: EvaluationConfigurationDraft, parsing: boolean) {
    const { documentContent: _document, ...fields } = draft;
    const configuration = { ...fields, id: randomUUID(), standardAnswer: draft.standardAnswer ?? '', editable: true,
      parseStatus: parsing ? 'parsing' as const : 'completed' as const };
    return { configuration, draft: structuredClone(draft), readyAt: parsing ? now() + 450 : now() };
  }

  function value(stored: StoredConfiguration) {
    const { configuration, draft } = stored;
    if (now() < stored.readyAt) return configuration;
    return { ...configuration, parseStatus: 'completed' as const, extractedKeyActions: extract(draft, configuration.id) };
  }

  function find(context: CallContext, id: string) {
    const record = owner(context).records.get(id);
    if (!record) throw requestError('EVALUATION_CONFIG_NOT_FOUND', 'not-found', '未找到该评测配置。');
    return record;
  }

  return {
    async list(context) {
      return { items: structuredClone([...owner(context).records.values()].map(value)), canBackfillAll: false };
    },
    async replace(context, configs, key) {
      once(context, 'replace', key, configs, () => {
        const records = owner(context).records;
        const entries = configs.map(draft => initial(draft, false));
        records.clear();
        for (const item of entries) records.set(item.configuration.id, item);
      });
    },
    async create(context, draft, key) {
      return once(context, 'create', key, draft, () => {
        const item = initial(draft, true);
        owner(context).records.set(item.configuration.id, item);
        return structuredClone(value(item));
      });
    },
    async read(context, id) {
      return structuredClone(value(find(context, id)));
    },
    async reparse(context, id, key) {
      once(context, 'reparse', key, id, () => {
        const record = find(context, id);
        record.configuration = { ...record.configuration, parseStatus: 'parsing' };
        record.readyAt = now() + 450;
      });
    },
    async backfill(context, options, key) {
      if (options.allUsers) throw requestError('EVALUATION_CONFIG_BACKFILL_FORBIDDEN', 'forbidden', '只能补齐本人有权限的评测配置。');
      return once(context, 'backfill', key, options, () => {
        const candidates = [...owner(context).records.values()].filter(({ configuration }) => configuration.datasetType !== 'outcome' &&
          (options.includeCompleted || !configuration.routingIntent));
        const results: RoutingBackfill['results'] = candidates.slice(0, options.limit).map(record => {
          const { configuration } = record;
          const query = configuration.query ?? '';
          const base = { id: configuration.id, query };
          if (!query.trim()) {
            const code = 'EVALUATION_CONFIG_QUERY_MISSING';
            const message = '需要提供路由问题。';
            const failure = reporter?.capture(requestError(code, 'invalid-content', message),
              { requestId: context.requestId, module: 'evaluation' }).response ?? error(context, code, message);
            return { ...base, status: 'failed', error: failure };
          }
          const anchors = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))].slice(0, 12);
          const intent = query.trim();
          record.configuration = { ...configuration, routingIntent: intent, routingAnchors: anchors };
          return { ...base, status: 'updated', intent, anchors };
        });
        const updated = results.filter(row => row.status === 'updated').length;
        return { processed: results.length, updated, failed: results.length - updated,
          remainingEstimate: Math.max(0, candidates.length - results.length), results };
      });
    },
  };
}

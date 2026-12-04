import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { EvaluationConfiguration, EvaluationConfigurationDraft, EvaluationConfigurationService } from '../interfaces/evaluation-configuration-service';
import { evaluationOperationKey, requestError } from '../validation/evaluation-request-input';
import { createRoutingBackfill, modelRequired, type RoutingBackfillRepository } from './evaluation-routing-backfill';
import { createConfigurationReparse, type ConfigurationParseOptions, type ConfigurationReparseRepository } from './evaluation-configuration-reparse';

export interface SavedConfiguration {
  readonly configuration: EvaluationConfiguration;
  readonly document?: string;
}
export interface EvaluationConfigurationRepository {
  list(context: WorkspaceContext): Promise<readonly EvaluationConfiguration[]>;
  read(context: WorkspaceContext, id: string): Promise<EvaluationConfiguration | undefined>;
  create(context: WorkspaceContext, key: string, fingerprint: string, make: () => SavedConfiguration): Promise<EvaluationConfiguration>;
  replace(context: WorkspaceContext, key: string, fingerprint: string, make: () => readonly SavedConfiguration[]): Promise<void>;
  readonly routingBackfill: RoutingBackfillRepository;
  readonly reparse: ConfigurationReparseRepository;
}

const notFound = () => requestError('EVALUATION_CONFIG_NOT_FOUND', 'not-found', 'Evaluation configuration not found.');
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function workspace(context: CallContext): WorkspaceContext {
  if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
    throw requestError('PROJECT_FORBIDDEN', 'forbidden', 'Workspace authorization is required.');
  }
  return { ...context, workspaceId: context.workspaceId };
}

export function createEvaluationConfiguration(
  records: EvaluationConfigurationRepository,
  reporter: ErrorReporter,
  options?: ConfigurationParseOptions,
): EvaluationConfigurationService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  const backfill = options && createRoutingBackfill(records.routingBackfill, reporter, options);
  const reparse = options && createConfigurationReparse(records.reparse, reporter, options);
  async function read(context: WorkspaceContext, id: string) {
    const current = await records.read(context, id);
    if (!current) throw notFound();
    return current;
  }

  function materialize(context: WorkspaceContext, draft: EvaluationConfigurationDraft): SavedConfiguration {
    const { documentContent: document, ...fields } = draft;
    const id = randomUUID();
    const extractedKeyActions = fields.keyActions?.map((point, index) => ({ ...point, id: id + '-' + index, controlFlowType: 'linear' as const }));
    const requiresExtraction = !extractedKeyActions?.length && (Boolean(document?.trim()) ||
      fields.datasetType !== 'routing' && Boolean(fields.standardAnswer?.trim()));
    const base = { ...fields, id, standardAnswer: draft.standardAnswer ?? '', editable: true };
    if (!requiresExtraction) return { document, configuration: { ...base, parseStatus: 'completed', extractedKeyActions } };
    const error = reporter.capture(modelRequired(), { module: 'evaluation', requestId: context.requestId }).response;
    return { document, configuration: { ...base, parseStatus: 'failed', error } };
  }

  return {
    async list(context) {
      const ctx = workspace(context);
      return { items: await records.list(ctx), canBackfillAll: options?.canBackfillAll(ctx) ?? false };
    },
    async read(context, id) {
      return read(workspace(context), id);
    },
    async create(context, draft, key) {
      const ctx = workspace(context);
      if (draft.datasetType === 'routing') {
        if (!draft.query?.trim() || (!draft.skill?.trim() && !draft.expectedSkills?.length)) {
          throw requestError('EVALUATION_CONFIG_ROUTING_REQUIRED', 'invalid-input', 'Provide a query and an expected Skill.');
        }
      } else if (!draft.skill?.trim() || !(draft.standardAnswer?.trim() || draft.documentContent?.trim())) {
        throw requestError('EVALUATION_CONFIG_OUTCOME_REQUIRED', 'invalid-input', 'Provide a target Skill and a standard answer or document.');
      }
      return records.create(ctx, evaluationOperationKey(key), fingerprint(draft), () => materialize(ctx, draft));
    },
    async replace(context, configs, key) {
      const ctx = workspace(context);
      return records.replace(ctx, evaluationOperationKey(key), fingerprint(configs), () => configs.map(draft => materialize(ctx, draft)));
    },
    async reparse(context, id, key) {
      if (!reparse) throw modelRequired();
      return reparse.enqueue(workspace(context), id, evaluationOperationKey(key));
    },
    async workOnce(context) {
      return reparse ? reparse.workOnce(context) : false;
    },
    async backfill(context, input, key) {
      if (!backfill) throw modelRequired();
      return backfill(workspace(context), evaluationOperationKey(key), input);
    },
  };
}

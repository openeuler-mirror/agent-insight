import { createHash } from 'node:crypto';
import type { WorkspaceContext, CallContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type { ModelConfigurationService, ModelRequestForwarder } from '../../model-config/model-configuration-service';
import type { ModelProtocolPath, ModelProxySummary, TaskModelCompleted, TaskModelProxyService, TaskModelStart } from '../task-model-service';
import { taskModelError } from '../task-model-input';

export type Authority = { ownerId: string; configId?: string };
export type Configuration = { ownerId: string; configId: string; model: string; protocol: ModelProtocolPath };
export type SessionDraft = { configuration: Configuration; input: TaskModelStart };
export type SessionCall = { id: string; input: string; start: string; end: string; result?: ModelProxySummary };
export type SealedSession = { session: SessionDraft; createdAt: string; sealedAt: string; calls: readonly SessionCall[] };
export interface TaskModelRecords {
  start(context: WorkspaceContext, taskId: string, draft: SessionDraft): Promise<SessionDraft>;
  reserveCall(context: WorkspaceContext, taskId: string, path: ModelProtocolPath, input: string): Promise<{ id: string; configuration: Configuration }>;
  settleCall(context: WorkspaceContext, taskId: string, id: string, result?: ModelProxySummary): Promise<void>;
  prepareArchive(context: WorkspaceContext, taskId: string): Promise<SealedSession | TaskModelCompleted>;
  complete(context: WorkspaceContext, taskId: string, result: TaskModelCompleted): Promise<TaskModelCompleted>;
}

const missingConfiguration = () => taskModelError('TASK_MODEL_CONFIG_REQUIRED', 'unavailable', 'Select a configured model for this capture task.');
const outOfDate = () => taskModelError('TASK_MODEL_CONFIGURATION_CHANGED', 'conflict', 'The model assigned to this capture task changed.');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function workspace(context: CallContext): WorkspaceContext {
  if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
    throw taskModelError('TASK_MODEL_FORBIDDEN', 'forbidden', 'The capture task requires an authorized workspace.');
  }
  return { ...context, workspaceId: context.workspaceId };
}

function archivePacket(context: WorkspaceContext, taskId: string, data: SealedSession) {
  const id = hash([context.projectId, context.workspaceId, context.principalId, taskId]);
  const traceId = id.slice(0, 32);
  const root = id.slice(32, 48);
  const nano = (date: string) => (BigInt(Date.parse(date)) * 1_000_000n).toString();
  const attr = (key: string, value: string | number) => ({ key, value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value } });
  const callSpans = data.calls.map(call => ({ traceId, spanId: hash(call.id).slice(0, 16), parentSpanId: root,
    name: 'model.request', kind: 3, startTimeUnixNano: nano(call.start), endTimeUnixNano: nano(call.end),
    attributes: [attr('gen_ai.operation.name', 'chat'), attr('gen_ai.request.model', data.session.configuration.model),
      attr('input', call.input), ...(call.result ? [
        attr('output', call.result.text.slice(0, 8_192)), attr('gen_ai.usage.input_tokens', call.result.inputTokens),
        attr('gen_ai.usage.output_tokens', call.result.outputTokens),
      ] : [])], status: { code: call.result ? 1 : 2 },
  }));
  const output = data.calls.slice().reverse().find(call => call.result?.text)?.result?.text.slice(0, 8_192) ?? '';
  const spans = [{ traceId, spanId: root, name: data.session.input.label || 'Task model capture', kind: 1,
    startTimeUnixNano: nano(data.createdAt), endTimeUnixNano: nano(data.sealedAt),
    attributes: [attr('agent.name', 'task-model'), attr('agent.framework', 'task-model'), attr('taskId', taskId),
      attr('input', data.session.input.query ?? ''), attr('output', output)],
    status: { code: data.calls.length > 0 && data.calls.every(call => !call.result) ? 2 : 1 },
  }, ...callSpans];
  return { traceId, content: Buffer.from(JSON.stringify({ resourceSpans: [{
    resource: { attributes: [attr('service.name', 'task-model')] },
    scopeSpans: [{ scope: { name: 'agent-insight.task-model' }, spans }],
  }] })) };
}

export function createNativeTaskModelProxy(options: {
  records: TaskModelRecords;
  models: Pick<ModelConfigurationService, 'readSettings'> & ModelRequestForwarder;
  authorizeTask(context: WorkspaceContext, taskId: string, action: 'start' | 'forward' | 'complete'): Promise<Authority>;
  archive(context: WorkspaceContext, content: Uint8Array, key: string): Promise<{ receiptId: string; state: string }>;
}): TaskModelProxyService {
  const { records, models } = options;
  return {
    async start(context, taskId, input) {
      const ctx = workspace(context);
      const authority = await options.authorizeTask(ctx, taskId, 'start');
      const authorized = { ...ctx, principalId: authority.ownerId };
      const settings = await models.readSettings(authorized);
      const selected = settings.configs.find(item => item.id === (authority.configId ?? settings.activeConfigId));
      if (!selected) throw missingConfiguration();
      if (input.model && input.model !== selected.model) throw outOfDate();
      const session = await records.start(ctx, taskId, { input, configuration: {
        ownerId: authority.ownerId, configId: selected.id, model: selected.model,
        protocol: selected.protocol === 'anthropic' ? 'v1/messages' : 'v1/chat/completions',
      } });
      return { status: 'ok', task_id: taskId, label: session.input.label, query: session.input.query,
        message: 'Task model capture started.' };
    },
    async forward(context, taskId, path, input) {
      const ctx = workspace(context);
      const authority = await options.authorizeTask(ctx, taskId, 'forward');
      if (Buffer.byteLength(JSON.stringify(input.payload)) > 256 * 1024) {
        throw taskModelError('TASK_MODEL_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The model request is too large.');
      }
      const excerpt = JSON.stringify(input.payload.messages).slice(0, 8_192);
      const call = await records.reserveCall(ctx, taskId, path, excerpt);
      const { configuration } = call;
      const forwardContext = { ...ctx, principalId: configuration.ownerId };
      let recorded = false;
      const settle = async (result?: ModelProxySummary) => {
        if (recorded) return;
        await records.settleCall(ctx, taskId, call.id, result);
        recorded = true;
      };
      try {
        if (configuration.ownerId !== authority.ownerId || authority.configId && authority.configId !== configuration.configId) throw outOfDate();
        const settings = await models.readSettings(forwardContext);
        if (settings.configs.find(item => item.id === configuration.configId)?.model !== configuration.model) throw outOfDate();
        const reply = await models.forwardRequest(forwardContext, configuration.configId, path, input, settle);
        if (reply.kind !== 'stream') return reply;
        return { kind: 'stream', chunks: (async function* () {
          try { yield* reply.chunks; }
          finally { await settle(); }
        })() };
      } catch (error) {
        await settle();
        throw error;
      }
    },
    async complete(context, taskId) {
      const ctx = workspace(context);
      await options.authorizeTask(ctx, taskId, 'complete');
      const prepared = await records.prepareArchive(ctx, taskId);
      if ('upload_result' in prepared) return prepared;
      const { traceId, content } = archivePacket(ctx, taskId, prepared);
      const receipt = await options.archive(ctx, content, 'task-model:' + traceId);
      if (receipt.state === 'failed') throw new ApplicationError({ code: 'TASK_MODEL_ARCHIVE_FAILED', category: 'unavailable',
        safeMessage: 'The task model Trace could not be archived.', retryable: true });
      return records.complete(ctx, taskId, {
        status: 'ok', summary: { task_id: taskId, framework: 'task-model', duration: (Date.parse(prepared.sealedAt) - Date.parse(prepared.createdAt)) / 1000,
          tokens: prepared.calls.reduce((tokens, call) => tokens + (call.result?.totalTokens ?? 0), 0),
          skills: [], query_preview: prepared.session.input.query?.slice(0, 50) },
        upload_result: { mode: 'native', archived: true, modelCalls: prepared.calls.length, traceId, receiptId: receipt.receiptId },
      });
    },
  };
}

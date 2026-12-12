import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { checkModelFinish, modelOutputLimit } from '../../foundation/model-config/model-configuration-input';
import type { ModelConfigurationService, ModelRequestForwarder } from '../../foundation/model-config/model-configuration-service';
import type { ModelProtocolPath } from '../../foundation/task-model/task-model-service';
import { requestError } from '../validation/evaluation-request-input';

export function modelResultJson(raw: string) {
  if (Buffer.byteLength(raw) > 256 * 1024) throw invalid();
  const text = raw.trim().replace(/^\s*```(?:json)?\s+([\s\S]*?)\s*```\s*$/i, '$1');
  try { return JSON.parse(text) as unknown; } catch { throw invalid(); }
}

export const invalid = () => requestError('SKILL_EVALUATION_MODEL_OUTPUT_INVALID', 'upstream-failure', '模型没有返回格式正确的评测数据。');
const unavailable = () => requestError('SKILL_EVALUATION_MODEL_REQUIRED', 'unavailable', '请为此评测配置可用的模型。');

export function createSkillTriggerModel(models?: Pick<ModelConfigurationService, 'readSettings'> & ModelRequestForwarder) {
  async function selection(context: WorkspaceContext, requested?: string) {
    if (!models) throw unavailable();
    const settings = await models.readSettings(context);
    const selected = settings.configs.find(config => config.id === (requested ?? settings.activeConfigId));
    if (!selected) throw unavailable();
    return selected;
  }

  return {
    async listConfigurations(context: WorkspaceContext) {
      return models ? (await models.readSettings(context)).configs.map(config => config.id) : [];
    },
    async selectConfiguration(context: WorkspaceContext, requested?: string) {
      return (await selection(context, requested)).id;
    },
    async detect(context: WorkspaceContext, input: { configId: string; name: string; description: string; query: string; timeoutMs: number }) {
      const configured = await selection(context, input.configId);
      const protocol: ModelProtocolPath = configured.protocol === 'anthropic' ? 'v1/messages' : 'v1/chat/completions';
      const schema = { type: 'object', properties: {}, additionalProperties: false };
      const tool = { name: 'invoke_skill', description: (input.name + ': ' + input.description).slice(0, 4000), parameters: schema };
      const messages = [{ role: 'user', content: input.query }];
      const guidance = 'A Skill is available as a tool. Call it only if its description is relevant to the user request. If it is not relevant, reply with text.';
      const anthropic = protocol === 'v1/messages';
      const maxTokens = modelOutputLimit(configured);
      const payload = anthropic ? { system: guidance, messages, max_tokens: maxTokens,
        tools: [{ name: tool.name, description: tool.description, input_schema: schema }], tool_choice: { type: 'auto' } }
        : { messages: [{ role: 'system', content: guidance }, ...messages], max_tokens: maxTokens,
          tools: [{ type: 'function', function: tool }], tool_choice: 'auto' };
      const timeout = AbortSignal.timeout(input.timeoutMs);
      const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
      const result = await models!.forwardRequest({ ...context, signal }, configured.id, protocol, {
        payload, inputTokens: Math.ceil(input.query.length / 4), maxTokens, stream: false, includeUsage: false,
      }, undefined, { operation: 'skill-experiment-trigger', taskId: context.requestId });
      if (result.kind !== 'json') throw invalid();
      const call = result.body as {
        stop_reason?: string; content?: readonly { type?: string; name?: string }[];
        choices?: readonly { finish_reason?: string; message?: { content?: unknown; tool_calls?: readonly {
          function?: { name?: string };
        }[] } }[];
      };
      checkModelFinish(anthropic ? call.stop_reason : call.choices?.[0]?.finish_reason, maxTokens);
      if (anthropic) {
        if (!Array.isArray(call.content) || !['tool_use', 'end_turn'].includes(call.stop_reason ?? '')) throw invalid();
        const tools = call.content.filter(chunk => chunk.type === 'tool_use');
        if (tools.some(chunk => chunk.name !== tool.name) || (call.stop_reason === 'tool_use') !== Boolean(tools.length)) throw invalid();
        return tools.length > 0;
      }
      const choice = call.choices?.[0];
      if (!choice?.message || !['stop', 'tool_calls'].includes(choice.finish_reason ?? '')) throw invalid();
      const tools = choice.message.tool_calls ?? [];
      if (!Array.isArray(tools) || tools.some(candidate => candidate.function?.name !== tool.name) ||
          (choice.finish_reason === 'tool_calls') !== Boolean(tools.length)) throw invalid();
      return tools.length > 0;
    },
  };
}

import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { modelOutputLimit, parseModelForwardRequest } from '../../../../packages/core/foundation/model-config/model-configuration-input';
import type { BoundModelForwarder, ModelConfigurationService, ModelGenerationService, ModelSettings } from '../../../../packages/core/foundation/model-config/model-configuration-service';
import type { PinnedTrajectoryEvaluator } from '../../../../packages/core/evaluation/interfaces/experiment-service';
import { encodeRuntimeTrace, type OpenCodeRuntimeEvents, type OpenCodeModelCall } from '../../../observation/agent-runtimes/opencode/runtime-trace';

export type GradingModels = Pick<ModelConfigurationService, 'readSettings'> & Pick<ModelGenerationService, 'bindModel'> & BoundModelForwarder;

export function selectJudgeModel({ configs, activeConfigId }: ModelSettings, model?: string) {
  const exact = configs.find(item => item.id === (model || activeConfigId));
  if (exact || !model) return exact;
  const matching = configs.filter(item => item.model === model);
  return matching.find(item => item.id === activeConfigId) ?? (matching.length === 1 ? matching[0] : undefined);
}

async function bind(context: WorkspaceContext, models: GradingModels | undefined, model?: string) {
  const config = models && selectJudgeModel(await models.readSettings(context), model);
  if (!models || !config) throw new ApplicationError({ code: 'TRAJECTORY_MODEL_REQUIRED', category: 'unavailable',
    safeMessage: 'Configure a model before running trajectory evaluation.', retryable: false });
  const binding = await models.bindModel(context, config.id);
  return { models, binding, config, output: modelOutputLimit(config, 16_384) };
}

// A binding never leaves the host. Retries of this evaluator use the same revision.
export function gradingModel(context: WorkspaceContext, models: GradingModels | undefined, evaluator: PinnedTrajectoryEvaluator,
  timeoutMs: number) {
  let deadline = 0;
  let bound: Awaited<ReturnType<typeof bind>> | undefined;
  let attempt = 0;
  let requests = 0;
  let events: OpenCodeRuntimeEvents | undefined;
  const calls: OpenCodeModelCall[] = [];
  return {
    get model() { return bound?.config.model; },
    async start() {
      bound ??= await bind(context, models, evaluator.model);
      events = undefined;
      requests = 0;
      calls.length = 0;
      deadline = Date.now() + timeoutMs;
      return { protocol: bound.config.protocol, timeoutMs, limit: { context: 65536, output: bound.output }, attempt: ++attempt };
    },
    async forward(id: number, payload: unknown) {
      if (!bound || id !== attempt || events || ++requests > 12) throw new Error('Invalid model request');
      const { models, binding, config, output } = bound;
      const anthropic = config.protocol === 'anthropic';
      const input = parseModelForwardRequest(payload);
      if (input.model !== 'bound') throw new Error('Unexpected model');
      const startedAt = Date.now();
      // The Harbor gateway processes one frame at a time. An expired model
      // request must release it before the verifier can start the next attempt.
      const remaining = deadline - startedAt;
      if (remaining <= 0) throw new Error('Evaluator deadline exceeded');
      let usage: OpenCodeModelCall['usage'];
      const reply = await models.forwardBoundRequest(context, binding, anthropic ? 'v1/messages' : 'v1/chat/completions',
        input.stream && !anthropic ? { ...input, includeUsage: true,
          payload: { ...input.payload, stream_options: { include_usage: true } } } : input,
        { maxOutputTokens: output, reportHttpErrors: true, timeoutMs: Math.min(180_000, remaining), operation: 'evaluation', taskId: context.requestId,
          onUsage: value => { usage = value; } });
      let body: string;
      if (reply.kind === 'stream') {
        const chunks = [];
        for await (const chunk of reply.chunks) chunks.push(chunk);
        body = Buffer.concat(chunks).toString();
      } else body = JSON.stringify(reply.body);
      const messages = input.payload.messages as OpenCodeModelCall['messages'];
      calls.push({ startedAt, endedAt: Date.now(), usage, messages: anthropic && input.payload.system
        ? [{ role: 'system', content: input.payload.system }, ...messages] : messages });
      return body;
    },
    finish(id: number, run: OpenCodeRuntimeEvents) {
      if (!bound || id !== attempt || events || !calls.length || !run?.sessionId || !Array.isArray(run.events) ||
          !Number.isSafeInteger(run.startedAt) || !Number.isSafeInteger(run.endedAt)) throw new Error('Invalid run events');
      events = run;
    },
    trace(caseId: string, trialId: string) {
      if (!events || !bound) return;
      return encodeRuntimeTrace(events, calls, bound.config.model, evaluator.name, {
        'evaluation.evaluator.id': evaluator.id, 'evaluation.evaluator.version': evaluator.version,
        'evaluation.evaluator.name': evaluator.name, 'evaluation.case.id': caseId, 'evaluation.grading_trial.id': trialId,
      });
    },
  };
}

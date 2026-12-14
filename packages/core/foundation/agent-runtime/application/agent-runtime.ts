import type { CallContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type { RuntimeModel } from '../../model-config/model-configuration-service';
import type { AgentRuntime, AgentRuntimeInput, WorkspaceInput } from '../interfaces/agent-runtime';
import type { RuntimeOptions, RuntimeProvider } from '../interfaces/internal/runtime-provider';
import { cancelled } from './concurrency-control';
import { withWorkspace } from './workspace';

export function createAgentRuntime<T>(provider: RuntimeProvider<T>, options: RuntimeOptions): AgentRuntime {
  const { key, version, capabilities, modelBinding } = provider;
  const { capacity, models, withBoundModel } = options;
  const binding = (revision: string) => key + '-registry:' + revision;

  async function execute(context: CallContext, input: AgentRuntimeInput, workspace?: WorkspaceInput) {
    const tools = Boolean(input.tools?.length);
    const timeout = input.timeoutMs ?? 120_000;
    const maximum = tools ? capabilities.maximumToolTimeoutMs ?? capabilities.maximumTimeoutMs : capabilities.maximumTimeoutMs;
    if (input.agentKey !== key || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > maximum ||
        typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.includes('\0')) {
      throw new ApplicationError({ code: 'AGENT_RUNTIME_INPUT_INVALID', category: 'invalid-input',
        safeMessage: 'Invalid Agent runtime input.', retryable: false });
    }
    if ((workspace && !capabilities.workspace) || (tools && !capabilities.toolProtocol)) {
      throw new ApplicationError({ code: 'AGENT_RUNTIME_UNSUPPORTED', category: 'unsupported-operation',
        safeMessage: 'The runtime does not support the requested operation.', retryable: false });
    }

    return capacity(context, async () => {
      const deadline = Date.now() + timeout;
      const timer = new AbortController();
      const handle = setTimeout(() => timer.abort(), timeout);
      const signal = context.signal ? AbortSignal.any([context.signal, timer.signal]) : timer.signal;
      const scope = { ...context, signal };
      const run = (model?: RuntimeModel) => withWorkspace(workspace, async (root, cwd, files) => {
        signal.throwIfAborted();
        const instance = await provider.initialize(scope, { root, cwd, deadline, model });
        const stop = () => provider.cancel(instance);
        signal.addEventListener('abort', stop, { once: true });
        try {
          if (signal.aborted) stop();
          signal.throwIfAborted();
          return await provider.execute(instance, model ? { ...input, model: undefined } : input, files);
        } finally {
          signal.removeEventListener('abort', stop);
          await provider.dispose(instance);
        }
      });

      async function dispatch() {
        if (withBoundModel) return withBoundModel(scope, input.model, run);
        if (!models) return run();
        const model = await models.resolveRuntimeModel(scope);
        if (input.model && (!model || input.model !== binding(model.revision))) {
          throw new ApplicationError({ code: 'AGENT_RUNTIME_MODEL_CHANGED', category: 'conflict',
            safeMessage: 'The registered model changed. Submit a new task.', retryable: false });
        }
        if (!model) throw new ApplicationError({ code: 'AGENT_RUNTIME_MODEL_REQUIRED', category: 'unavailable',
          safeMessage: 'Select an active model in Model Registry.', retryable: false });
        return run(model);
      }

      try {
        const output = await dispatch();
        signal.throwIfAborted();
        return output;
      } catch (error) {
        if (context.signal?.aborted) throw cancelled();
        if (timer.signal.aborted) throw new ApplicationError({ code: 'AGENT_RUNTIME_TIMEOUT', category: 'unavailable',
          safeMessage: 'Agent execution timed out.', retryable: true });
        throw error;
      } finally {
        clearTimeout(handle);
      }
    });
  }

  return {
    key, version, modelBinding,
    capabilities: () => capabilities,
    ...(models && {
      async bindRuntimeModel(context: CallContext) {
        const current = await models.resolveRuntimeModel(context);
        return current && binding(current.revision);
      },
    }),
    async run(context, input) {
      return (await execute(context, input)).result;
    },
    async runWorkspace(context, workspace) {
      const { result, files } = await execute(context,
        { agentKey: key, prompt: workspace.prompt, timeoutMs: workspace.timeoutMs }, workspace);
      return { text: result.text, files };
    },
  };
}

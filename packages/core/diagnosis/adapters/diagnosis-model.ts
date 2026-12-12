import type { AgentRuntimeProvider } from '../../foundation/agent-runtime';
import { createToolAgentRuntime } from '../../foundation/agent-runtime/adapters/tool-agent';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { Logger } from '../../foundation/common/logging/logger';
import type { ModelConfigurationService, ModelGenerationService } from '../../foundation/model-config/model-configuration-service';
import { diagnosisError } from '../validation/diagnosis-input';

type RegisteredModels = Pick<ModelConfigurationService, 'readSettings'> & Pick<ModelGenerationService, 'bindModel' | 'completeBoundText'>;
const registeredPrefix = 'registry:';

/** Persist the owner's selected configuration and revision when the run is submitted. */
export function createDiagnosisModel(options: { runtime?: AgentRuntimeProvider; models?: RegisteredModels }) {
  return {
    async select(context: CallContext) {
      const { runtime, models } = options;
      if (models) {
        const { activeConfigId } = await models.readSettings(context);
        if (activeConfigId) {
          const binding = await models.bindModel(context, activeConfigId);
          return registeredPrefix + binding.configId + ':' + binding.revision;
        }
      }
      if (!runtime) throw diagnosisError('DIAGNOSIS_MODEL_REQUIRED', 'unavailable', 'Register and activate a model before starting diagnosis.');
      return runtime.modelBinding ?? 'runtime:' + runtime.key + ':' + runtime.version;
    },
  };
}

/** Dispatch using the saved binding even if the user later changes their active model. */
export function usesRegisteredDiagnosisModel(key?: string) {
  return key?.startsWith(registeredPrefix) === true;
}

/** Run the diagnosis tools with the account-scoped model, checking its revision on every call. */
export function createRegisteredDiagnosisRuntime(models: RegisteredModels, logger: Logger, instanceId: string) {
  return createToolAgentRuntime({
    logger, instanceId,
    async complete(context, prompt, key) {
      const binding = /^registry:([^:]+):([a-f0-9]{64})$/.exec(key ?? '');
      if (!binding) throw diagnosisError('DIAGNOSIS_MODEL_BINDING_INVALID', 'conflict', 'The registered diagnosis model binding is invalid.');
      const text = await models.completeBoundText(context, { configId: binding[1], revision: binding[2] }, prompt,
        { json: true, maxOutputTokens: 8192, timeoutMs: 180_000 });
      return { text };
    },
  });
}

import type { RegisteredModels } from '../interfaces/internal/registered-models';
import type { AgentRuntimeProvider } from '../../foundation/agent-runtime';
import type { CallContext } from '../../foundation/common/context/call-context';
import { diagnosisError } from '../validation/diagnosis-input';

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

/** Recover the account configuration and revision saved with this diagnosis run. */
export function registeredDiagnosisBinding(key?: string) {
  const binding = /^registry:([^:]+):([a-f0-9]{64})$/.exec(key ?? '');
  if (!binding) throw diagnosisError('DIAGNOSIS_MODEL_BINDING_INVALID', 'conflict', 'The registered diagnosis model binding is invalid.');
  return { configId: binding[1], revision: binding[2] };
}

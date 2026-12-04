import type { ModelConfigurationService, ModelRequestForwarder } from '../../foundation/model-config/model-configuration-service';
import type { CaptureModelService } from '../interfaces/capture-model-service';
import { observationError } from '../validation/observation-errors';

export function createCaptureModelForwarding(configuration: Pick<ModelConfigurationService, 'readSettings'> &
  ModelRequestForwarder | undefined): CaptureModelService {
  return {
    async forward(context, path, input) {
      if (!configuration) throw observationError('OBSERVATION_MODEL_PROXY_NOT_CONFIGURED', 'unavailable',
        'Configure a project model before using the capture proxy.');
      const settings = await configuration.readSettings(context);
      const protocol = path === 'v1/messages' ? 'anthropic' : 'openai-compatible';
      const candidates = settings.configs.filter(item => item.model === input.model && item.protocol === protocol);
      const selected = candidates.find(item => item.id === settings.activeConfigId) ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!selected) throw observationError('OBSERVATION_MODEL_PROXY_NOT_CONFIGURED', 'not-found',
        'No unambiguous configured model matches this capture request.');
      return configuration.forwardRequest(context, selected.id, path, input);
    },
  };
}

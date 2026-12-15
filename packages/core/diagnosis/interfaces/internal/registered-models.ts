import type { BoundModelForwarder, ModelConfigurationService, ModelGenerationService } from '../../../foundation/model-config/model-configuration-service';

/** Account-scoped model access required by diagnosis. */
export type RegisteredModels = Pick<ModelConfigurationService, 'readSettings'> & Pick<ModelGenerationService, 'bindModel'> & BoundModelForwarder;

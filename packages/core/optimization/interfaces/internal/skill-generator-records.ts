import type { InteractiveAgentService } from '../../../foundation/agent-runtime/interfaces/interactive-service';
import type { CallContext, WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ErrorDefinition } from '../../../foundation/common/errors/error-code';
import type { ModelConfigurationService, ModelGenerationService } from '../../../foundation/model-config/model-configuration-service';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { GeneratorAttachment, GeneratorSession, GeneratorSettings, GeneratorSummary } from '../skill-generator-service';

export interface GeneratorFile {
  content: string;
  createdAt: string;
  modifiedAt: string;
}

export interface SavedGeneratorAttachment {
  meta: GeneratorAttachment;
  ref: ArtifactRef;
}

export interface GeneratorRun {
  id: string;
  key?: string;
  fingerprint: string;
  status: 'running' | 'done' | 'cancelled' | 'failed';
  expiresAt: number;
  text?: string;
  failure?: ErrorDefinition;
}

export interface GeneratorRecord extends GeneratorSummary {
  files: Record<string, GeneratorFile>;
  settings: GeneratorSettings;
  messages: GeneratorSession['messages'];
  attachments: SavedGeneratorAttachment[];
  runs: GeneratorRun[];
}

export interface GeneratorRecords {
  scope(context: CallContext): WorkspaceContext;
  list(context: CallContext): Promise<GeneratorSummary[]>;
  open(context: CallContext, title: string, key: string | undefined, timestamp: string): Promise<GeneratorRecord>;
  read(context: CallContext, id: string): Promise<GeneratorRecord>;
  update(context: CallContext, id: string, change: (record: GeneratorRecord) => void): Promise<GeneratorRecord>;
  remove(context: CallContext, id: string): Promise<void>;
}

export interface SkillGeneratorProviders {
  instructions?: string;
  models?: Pick<ModelConfigurationService, 'readSettings'> & Pick<ModelGenerationService, 'bindModel' | 'completeBoundText'>;
  generate(context: CallContext, input: { settings: GeneratorSettings; prompt: string }): Promise<string>;
  interactive?: InteractiveAgentService;
  search?(context: CallContext, query: string): Promise<readonly { title: string; url: string; content: string }[]>;
}

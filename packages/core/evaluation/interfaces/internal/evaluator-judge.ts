import type { CallContext } from '../../../foundation/common/context/call-context';
import type { ModelTextForwarder } from '../../../foundation/model-config/model-configuration-service';

export interface EvaluatorJudgeDependencies {
  resolveModel(context: CallContext): Promise<ModelTextForwarder | undefined>;
  runAgent?(context: CallContext, prompt: string, timeoutMs: number): Promise<string>;
  runWorkspace?(context: CallContext, input: {
    prompt: string;
    files: Readonly<Record<string, string>>;
    timeoutMs?: number;
  }): Promise<string>;
}

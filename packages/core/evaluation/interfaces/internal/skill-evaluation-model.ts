import type { WorkspaceContext } from '../../../foundation/common/context/call-context';

export type EvaluationTextModel = (context: WorkspaceContext, prompt: string, configId?: string) => Promise<{ text: string } | undefined>;

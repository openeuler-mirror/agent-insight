import type { CallContext } from '../../../common/context/call-context';
import type { RuntimeModel, RuntimeModelSource } from '../../../model-config/model-configuration-service';
import type { AgentRuntimeInput, AgentRuntimeOutput, RuntimeCapabilities, WorkspaceInput } from '../agent-runtime';

export interface RuntimeEnvironment {
  readonly root: string;
  readonly cwd: string;
  readonly deadline: number;
  readonly model?: RuntimeModel;
}

export interface RuntimeWorkspace {
  readonly purpose?: WorkspaceInput['purpose'];
  readonly paths: readonly string[];
  readonly writable: readonly string[];
  readonly onTool: WorkspaceInput['onTool'];
}

/** One instance belongs to one admitted call. Execution settles only after child processes stop. */
export interface RuntimeProvider<Instance> {
  readonly key: string;
  readonly version: string;
  readonly capabilities: RuntimeCapabilities;
  readonly modelBinding?: string;
  initialize(context: CallContext, environment: RuntimeEnvironment): Promise<Instance>;
  execute(instance: Instance, input: AgentRuntimeInput, workspace?: RuntimeWorkspace): Promise<AgentRuntimeOutput>;
  cancel(instance: Instance): void;
  dispose(instance: Instance): Promise<void>;
}

export type RuntimeCapacity = <T>(context: CallContext, execute: () => Promise<T>) => Promise<T>;

export type BoundModelSession = <T>(context: CallContext, binding: string | undefined,
  execute: (model: RuntimeModel) => Promise<T>) => Promise<T>;

export type RuntimeOptions = { readonly capacity: RuntimeCapacity } & (
  | { readonly models?: RuntimeModelSource; readonly withBoundModel?: never }
  | { readonly models?: never; readonly withBoundModel: BoundModelSession }
);

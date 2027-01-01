/**
 * Defines the contract through which evaluation, diagnosis, and optimization call the platform's built-in Agent execution capability.
 *
 * @packageDocumentation
 */
import type { CallContext } from '../../common/context/call-context';
import type { ArtifactRef } from '../../common/shared-interfaces/artifact-ref';

/**
 * A tool that the calling module exposes to the Agent during a `run` that passes `tools`.
 *
 * @remarks
 * Only the entries passed in `AgentRuntimeInput.tools` are reachable by the model; the runtime never loads tools from project files.
 * Caller: the runtime provider invokes it, see `packages/core/foundation/agent-runtime/adapters/tool-agent.ts` and `packages/core/foundation/agent-runtime/adapters/opencode/native-tools.ts`.
 */
export interface AgentRuntimeTool {
  /** Tool name shown to the model; lowercase letters and underscores only, 1 to 32 characters, unique within one run. */
  readonly name: string;
  /** Usage explanation handed to the model next to the tool name. */
  readonly description: string;
  /** When true, delegated read-only research tasks may also invoke the tool; other tools are rejected there. */
  readonly readOnly?: boolean;
  /**
   * JSON Schema of the arguments that the model must supply.
   *
   * @defaultValue `{ type: 'object', additionalProperties: true }`
   */
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  /**
   * Executes the tool once with the arguments the model produced.
   *
   * @param context - call context; its signal aborts when the run is cancelled or times out
   * @param input - the arguments the model produced; under the JSON tool protocol the object also carries the `tool` field
   * @param scope - execution mode; `readOnly` is true while serving a delegated read-only research task
   * @returns `output` is handed back to the model as the tool result; set `completed` to true when the tool that proves task completion has succeeded, which ends the run
   * @remarks
   * Cancellation: honors `context.signal`; a tool that observes the abort should stop and reject.
   */
  invoke(context: CallContext, input: Readonly<Record<string, unknown>>, scope: { readonly readOnly: boolean }):
    Promise<{ readonly output: unknown; readonly completed?: boolean }>;
}

/**
 * Describes one Agent task submitted to `AgentRuntime.run`.
 *
 * @remarks
 * The runtime validates `agentKey`, `prompt` and `timeoutMs` before admitting the task. The bundled providers reject further fields as noted on each member.
 */
export interface AgentRuntimeInput {
  /** Must equal the `key` of the runtime that the task is submitted to. */
  readonly agentKey: string;
  /** Task text; must not be blank or contain a NUL character. The OpenCode provider limits it to 24 KiB, or 512 KiB when `systemAgent` is set. */
  readonly prompt: string;
  /** Trusted platform/Skill instructions; source evidence belongs in task input or tools. */
  readonly system?: string;
  /** Reserved for artifact inputs; the bundled providers reject a non-empty list with `AGENT_RUNTIME_INPUT_INVALID`. */
  readonly inputs?: readonly ArtifactRef[];
  /**
   * Budget for the whole run, measured from admission; valid range is 1 to `RuntimeCapabilities.maximumTimeoutMs`, or to `maximumToolTimeoutMs` when `tools` are passed.
   *
   * @defaultValue `120000`
   */
  readonly timeoutMs?: number;
  /** Model binding returned by `bindRuntimeModel`; when omitted, the runtime uses the project's active model. */
  readonly model?: string;
  /** Name of the platform Agent persona whose trusted instructions are in `system`. */
  readonly systemAgent?: string;
  /** Tools that the model may call; names must be unique lowercase identifiers. Requires `RuntimeCapabilities.toolProtocol`. */
  readonly tools?: readonly AgentRuntimeTool[];
  /**
   * False only when the caller performs its own authoritative post-run validation.
   *
   * @defaultValue `true`
   */
  readonly requireToolCompletion?: boolean;
  /**
   * Progress callback; invoked after each tool call settles with `status` `completed` or `rejected`, where `code` carries the stable error code of a rejection.
   *
   * @remarks
   * The OpenCode provider also reports each finished model step as a `completed` event whose `name` is a token summary.
   */
  readonly onEvent?: (event: {
    /** Always `tool`. */
    readonly kind: 'tool';
    /** Name of the tool; `unknown` when the reply of the model was not a valid tool call. */
    readonly name: string;
    /** Stable error code of the rejected call. */
    readonly code?: string;
    /** Whether the call completed or was rejected. */
    readonly status: 'completed' | 'rejected';
  }) => void | Promise<void>;
}

/**
 * Describes the result of one completed Agent task.
 *
 * @remarks
 * The bundled providers return an empty `artifacts` list and leave `traceId` unset; calling modules persist outputs themselves.
 */
export interface AgentRuntimeOutput {
  /** The final reply of the Agent. */
  readonly text: string;
  /** Artifacts produced by the run. */
  readonly artifacts: readonly ArtifactRef[];
  /** Identifier of the Trace recorded for the run. */
  readonly traceId?: string;
  /** Identifier of the provider session that produced the reply; the OpenCode provider sets it. */
  readonly sessionId?: string;
}

/**
 * Describes one workspace run submitted to `AgentRuntime.runWorkspace`; the Agent reads and edits the declared files inside an isolated temporary directory.
 *
 * @remarks
 * Every path must be relative, use `/` separators, and contain only `A-Z`, `a-z`, `0-9`, `_`, `.`, space, `/` or `-`. No segment may be empty, start with `.`, or be `.` or `..`, and no path may be the parent of another declared path. At least one path must be declared across `files` and `writable`, and the total size of `files` must not exceed 512 KiB. A violation rejects the run with `AGENT_RUNTIME_INPUT_INVALID`.
 */
export interface WorkspaceInput {
  /**
   * Budget for the whole run; same range as `AgentRuntimeInput.timeoutMs`.
   *
   * @defaultValue `120000`
   */
  timeoutMs?: number;
  /** Task text; same constraints as `AgentRuntimeInput.prompt`. */
  prompt: string;
  /** Files written into the working directory before the run, keyed by relative path; the Agent can read every declared path. */
  files: Readonly<Record<string, string>>;
  /** Paths that the Agent may create or edit; each entry must satisfy the path rules and may name a file that is not in `files`. */
  writable: readonly string[];
  /**
   * Progress callback; invoked after a file tool call settles, at most 80 times per run.
   *
   * @remarks
   * `path` is set only when the tool targeted one of the declared paths.
   */
  onTool(event: {
    /** Always `tool`. */
    kind: 'tool';
    /** Name of the file tool. */
    tool: string;
    /** Declared path that the tool targeted. */
    path?: string;
    /** Whether the call completed or errored. */
    status: 'completed' | 'error';
  }): Promise<void>;
}

/**
 * Describes the files of a workspace after `AgentRuntime.runWorkspace` returns.
 *
 * @remarks
 * Only declared paths that exist after the run are returned. Each file is read as UTF-8, and the total must not exceed 512 KiB; otherwise the call rejects with `AGENT_RUNTIME_FAILED`.
 */
export interface WorkspaceOutput {
  /** The final reply of the Agent. */
  readonly text: string;
  /** Contents of the declared paths after the run, keyed by the declared relative path. */
  readonly files: Record<string, string>;
}

/**
 * Declares which operations one runtime supports; read it with `AgentRuntime.capabilities` before relying on tools or a workspace.
 *
 * @remarks
 * Requesting an unsupported operation rejects the call with `AGENT_RUNTIME_UNSUPPORTED`.
 */
export interface RuntimeCapabilities {
  /** True when `runWorkspace` is supported. */
  readonly workspace: boolean;
  /**
   * Protocol used to expose `AgentRuntimeInput.tools`; `native` passes them through the tool mechanism of the provider and `json` asks the model to reply with a JSON tool call.
   *
   * @remarks
   * When omitted, passing `tools` is unsupported.
   */
  readonly toolProtocol?: 'native' | 'json';
  /** Upper bound for `timeoutMs` of ordinary tasks, in milliseconds. */
  readonly maximumTimeoutMs: number;
  /** Upper bound for `timeoutMs` of tasks that pass `tools`, in milliseconds; `maximumTimeoutMs` applies when omitted. */
  readonly maximumToolTimeoutMs?: number;
}

/**
 * A built-in Agent execution capability; evaluation, diagnosis, and optimization call it to run model tasks and workspace edits.
 *
 * @remarks
 * Scope: the task runs with the `context` of the caller; what it may read or write is decided by the calling module and its tools.
 * State: the runtime keeps no state across calls, so a retry is a new run. Model-dependent runs are pinned through `bindRuntimeModel`.
 * Caller: `apps/server/src/bootstrap/http.ts`, `apps/server/src/bootstrap/diagnosis-copilot.ts`, `packages/core/evaluation/application/workbench-native.ts`, `packages/core/evaluation/application/candidate-comparison.ts`, `extensions/diagnosis/analyzers/artifact-diagnosis/index.ts`, `extensions/evaluation/evaluators/opencode-judge.ts`.
 */
export interface AgentRuntime {
  /** Stable identifier of the runtime; pass it as `AgentRuntimeInput.agentKey`. The bundled runtimes use `opencode` and `platform-tool-agent`. */
  readonly key: string;
  /** Version of the runtime implementation. */
  readonly version: string;
  /**
   * Opaque fingerprint of a fixed model snapshot.
   *
   * @remarks
   * Present only when the provider runs a fixed model. Pass it as `AgentRuntimeInput.model` so that the task fails with `AGENT_RUNTIME_MODEL_CHANGED` instead of running on a different model.
   */
  readonly modelBinding?: string;
  /**
   * Returns the model binding that pins a task to the active model of the project.
   *
   * @param context - call context; carries the caller identity and the project scope
   * @returns the binding to pass as `AgentRuntimeInput.model`, or `undefined` when no active model is configured
   * @remarks
   * Available only when the runtime resolves models from the registry.
   * Caller: `packages/core/diagnosis/adapters/diagnosis-model.ts`.
   */
  bindRuntimeModel?(context: CallContext): Promise<string | undefined>;
  /**
   * Returns the supported operations and timeout limits.
   *
   * @returns the capabilities as configured at startup; they do not change between calls
   */
  capabilities(): RuntimeCapabilities;
  /**
   * Runs one Agent task and returns its final reply.
   *
   * @param context - call context; carries the caller identity and an optional abort signal
   * @param input - the task; `agentKey` must equal the `key` of this runtime
   * @returns the final reply; the run has finished and its processes and temporary files have been released
   * @throws {AppError} AGENT_RUNTIME_INPUT_INVALID - `agentKey` is not the `key` of this runtime, `prompt` is blank or contains a NUL character, `timeoutMs` is outside the allowed range, or tool names are not unique lowercase identifiers
   * @throws {AppError} AGENT_RUNTIME_UNSUPPORTED - `tools` are passed while `RuntimeCapabilities.toolProtocol` is not declared
   * @throws {AppError} AGENT_RUNTIME_MODEL_REQUIRED - no active model is configured for the project
   * @throws {AppError} AGENT_RUNTIME_MODEL_CHANGED - `input.model` does not match the currently registered model
   * @throws {AppError} AGENT_RUNTIME_CANCELLED - `context.signal` aborted, including while waiting for a free execution slot
   * @throws {AppError} AGENT_RUNTIME_TIMEOUT - the run exceeded `timeoutMs`
   * @throws {AppError} AGENT_RUNTIME_VERIFICATION_REQUIRED - no tool reported completion although `requireToolCompletion` is not `false`
   * @throws {AppError} AGENT_RUNTIME_TURN_LIMIT - the Agent needed more model turns than the provider allows
   * @throws {AppError} AGENT_RUNTIME_CONTEXT_LIMIT - the conversation or a tool input exceeded the size limit of the provider
   * @throws {AppError} AGENT_RUNTIME_TOOL_OUTPUT_LIMIT - a single tool result exceeded the size limit of the provider
   * @throws {AppError} AGENT_RUNTIME_REPEATED_TOOL_FAILURE - three tool calls in a row failed
   * @throws {AppError} AGENT_RUNTIME_MODEL_OUTPUT_INVALID - the model did not reply with a valid tool call three times in a row
   * @throws {AppError} MODEL_COMPLETION_TRUNCATED - the output of the model was truncated again after one concise retry
   * @throws {AppError} AGENT_RUNTIME_TOOLS_UNAVAILABLE - the tool channel of the provider did not become ready
   * @throws {AppError} AGENT_RUNTIME_ISOLATION_UNAVAILABLE - the provider could not verify its isolated configuration
   * @throws {AppError} AGENT_RUNTIME_CONFIG_INVALID - the provider configuration is invalid for the requested model
   * @throws {AppError} DIAGNOSIS_MODEL_REQUIRED - the model service returned no completion
   * @throws {AppError} AGENT_RUNTIME_FAILED - the provider process failed or returned no complete reply
   * @remarks
   * Timeout: `timeoutMs` starts once the call is admitted; calls beyond the process-wide concurrency limit wait for a free slot.
   * Cancellation: honors `context.signal` while waiting for a slot and during execution.
   * @example
   * ```ts
   * import type { AgentRuntime } from './agent-runtime';
   * import type { WorkspaceContext } from '../../common/context/call-context';
   *
   * declare const runtime: AgentRuntime;
   * declare const context: WorkspaceContext;
   *
   * const output = await runtime.run(context, { agentKey: runtime.key, prompt: 'Summarize the findings.', timeoutMs: 60_000 });
   * ```
   */
  run(context: CallContext, input: AgentRuntimeInput): Promise<AgentRuntimeOutput>;
  /**
   * Runs one Agent task inside an isolated temporary workspace and returns the edited files.
   *
   * @param context - call context; carries the caller identity and an optional abort signal
   * @param input - the task and the declared files; at least one path must be declared
   * @returns the final reply and the contents of every declared path that exists after the run; the temporary directory has been removed
   * @throws {AppError} AGENT_RUNTIME_INPUT_INVALID - `prompt` or `timeoutMs` violates the rules of `AgentRuntimeInput`, or the declared paths violate the rules in `WorkspaceInput`
   * @throws {AppError} AGENT_RUNTIME_UNSUPPORTED - `RuntimeCapabilities.workspace` is `false`
   * @throws {AppError} AGENT_RUNTIME_MODEL_REQUIRED - no active model is configured for the project
   * @throws {AppError} AGENT_RUNTIME_CANCELLED - `context.signal` aborted
   * @throws {AppError} AGENT_RUNTIME_TIMEOUT - the run exceeded `timeoutMs`
   * @throws {AppError} AGENT_RUNTIME_FAILED - the provider process failed, an output path is not a regular file, or the output exceeds 512 KiB
   * @throws {AppError} AGENT_RUNTIME_ISOLATION_UNAVAILABLE - the provider could not verify its isolated configuration
   * @throws {AppError} AGENT_RUNTIME_CONFIG_INVALID - the provider configuration is invalid
   * @remarks
   * Access: the Agent reads every declared path and edits only those in `writable`.
   * Cancellation: honors `context.signal`; the temporary directory is removed before the call rejects.
   * Caller: `apps/server/src/bootstrap/diagnosis-copilot.ts`.
   * @example
   * ```ts
   * import type { AgentRuntime } from './agent-runtime';
   * import type { WorkspaceContext } from '../../common/context/call-context';
   *
   * declare const runtime: AgentRuntime;
   * declare const context: WorkspaceContext;
   *
   * const output = await runtime.runWorkspace(context, {
   *   prompt: 'Rewrite the summary section.',
   *   files: { 'README.md': '# Title' },
   *   writable: ['README.md'],
   *   onTool: async () => {},
   * });
   * ```
   */
  runWorkspace(context: CallContext, input: WorkspaceInput): Promise<WorkspaceOutput>;
}

/**
 * An `AgentRuntime` without `runWorkspace`; modules that only submit ordinary tasks depend on this shape.
 *
 * @remarks
 * Caller: `packages/core/diagnosis/adapters/diagnosis-model.ts`, `packages/core/evaluation/application/candidate-comparison.ts`, `packages/core/evaluation/application/workbench-native.ts`, `apps/server/src/bootstrap/optimization-candidates.ts`.
 */
export type AgentTaskRuntime = Omit<AgentRuntime, 'runWorkspace'>;

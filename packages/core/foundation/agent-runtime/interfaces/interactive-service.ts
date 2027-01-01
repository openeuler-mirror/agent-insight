/**
 * Defines the contract for interactive Agent sessions that pause for the permission or the answer of the user, and for the replies that resume them.
 *
 * @packageDocumentation
 */
import type { CallContext, WorkspaceContext } from '../../common/context/call-context';
import type { ApiError } from '../../common/errors/safe-error';

/**
 * A request that the Agent raises during an interactive run and waits for the user to answer.
 *
 * @remarks
 * `event` is the discriminant: `permission` asks the user to allow a restricted tool call and `question` asks the user to answer one or more questions.
 */
export type RuntimePrompt =
  | {
    /** Asks the user to allow a restricted tool call. */
    event: 'permission';
    /** Details of the permission request. */
    data: {
      /** Handle of the prompt; quote it as `requestId` in the reply. */
      requestId: string;
      /** Short description shown to the user. */
      title: string;
      /** Up to eight path patterns that the permission covers. */
      pattern?: string[];
    };
  }
  | {
    /** Asks the user to answer one or more questions. */
    event: 'question';
    /** Details of the question request. */
    data: {
      /** Handle of the prompt; quote it as `requestId` in the reply. */
      requestId: string;
      /** Up to 32 questions; a reply provides one selection per question. */
      questions: {
        /** Question text shown to the user. */
        question: string;
        /** True when the user may answer with free text instead of selecting an option. */
        custom?: boolean;
        /** Up to 64 selectable answers. */
        options?: { label: string }[];
      }[];
    };
  };

/**
 * An event delivered to the `emit` callback of `InteractiveAgentService.run`.
 *
 * @remarks
 * `event` is the discriminant: a `RuntimePrompt` event must be shown to the user, and `interaction_timeout` reports that a prompt expired and was answered with `reject` or `null` on behalf of the user.
 */
export type RuntimeDialogEvent = RuntimePrompt | {
  /** Reports that a prompt expired before the user answered it. */
  event: 'interaction_timeout';
  /** Details of the expiry. */
  data: {
    /** Handle of the expired prompt. */
    requestId: string;
    /** The reported error; its code is `RUNTIME_INTERACTION_TIMEOUT`. */
    error: ApiError;
  };
};

/**
 * Identifies the conversation that an interaction belongs to.
 *
 * @remarks
 * `kind` is the discriminant: `agent-stream` names a streaming Agent run by `streamId` and `generator` names a Skill generator session by `sessionId`.
 */
export type RuntimeInteractionScope =
  {
    /** Names a streaming Agent run. */
    kind: 'agent-stream';
    /** Identifier of the streaming Agent run. */
    streamId: string;
  }
  | {
    /** Names a Skill generator session. */
    kind: 'generator';
    /** Identifier of the Skill generator session. */
    sessionId: string;
  };

/**
 * The answer of the user to one pending prompt, submitted with `InteractiveAgentService.reply`.
 *
 * @remarks
 * `kind` is the discriminant and must equal the kind of the prompt that is being answered.
 */
export type InteractionReply = {
  /** Handle of the prompt that is being answered. */
  requestId: string;
  /** Conversation in which the prompt was raised; must match the scope passed to `InteractiveAgentService.run`. */
  scope: RuntimeInteractionScope;
} & (
  | {
    /** Answers a `permission` prompt. */
    kind: 'permission';
    /** `once` allows this call, `always` allows it together with later matching calls, and `reject` denies it. */
    reply: 'once' | 'always' | 'reject';
  }
  | {
    /** Answers a `question` prompt. */
    kind: 'question';
    /** Selected option labels; `string[]` answers one question and `string[][]` provides one selection per question. Pass `null` to decline. */
    reply: string[] | string[][] | null;
  }
);

/**
 * Locates one stored interaction by the workspace that owns it, the conversation scope, and the request.
 *
 * @remarks
 * Records are isolated by project, workspace, and owner; an interaction is visible only to the account that raised it.
 */
export type DialogScope = {
  /** Workspace context of the account that raised the prompt. */
  context: WorkspaceContext;
  /** Conversation in which the prompt was raised. */
  scope: RuntimeInteractionScope;
  /** Handle of the prompt. */
  requestId: string;
};

/**
 * Runs Agent sessions that pause for the permission or the answer of the user, and forwards the replies of the user to them.
 *
 * @remarks
 * Scope: `context` must carry a `workspaceId`; interactions are isolated by project, workspace, and owner.
 * State: each prompt is stored with a request id. A reply is matched by request id and conversation scope, and is deduplicated by its idempotency key.
 * Caller: `packages/core/optimization/application/skill-generator.ts`; replies also arrive through `apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts`.
 */
export interface InteractiveAgentService {
  /**
   * Runs one interactive Agent session and emits every prompt for the caller to show to the user.
   *
   * @param context - call context; must carry a `workspaceId` and may carry an abort signal
   * @param input - the session request: the conversation `scope`, the opening `prompt`, and two timeouts
   * @param emit - receives each prompt and each expiry while the session runs
   * @returns the final reply, the identifier of the runtime that ran the session, and how the interaction ended: `answered` when at least one reply was submitted, `auto-deny` when the Agent raised no prompt, and `timed-out` when a prompt expired
   * @throws {AppError} RUNTIME_INTERACTION_FORBIDDEN - `context` carries no `workspaceId`
   * @throws {AppError} RUNTIME_INTERACTION_LIMIT - the Agent raised more than 64 prompts in one session
   * @throws {AppError} RUNTIME_INTERACTIVE_PROVIDER_FAILED - the configured Agent server failed or returned an unusable response
   * @remarks
   * Timeout: `timeoutMs` bounds the whole session and `interactionTimeoutMs` bounds each wait for a reply; an expired prompt is answered with `reject` or `null`.
   * Cancellation: aborting `context.signal` stops the session.
   * @example
   * ```ts
   * import type { InteractiveAgentService, RuntimeDialogEvent } from './interactive-service';
   * import type { WorkspaceContext } from '../../common/context/call-context';
   *
   * declare const service: InteractiveAgentService;
   * declare const context: WorkspaceContext;
   * declare const forward: (event: RuntimeDialogEvent) => void;
   *
   * const result = await service.run(context, { scope: { kind: 'generator', sessionId: 'gen-1' }, prompt: 'Draft the Skill.' }, forward);
   * ```
   */
  run(context: CallContext, input: {
    /** Conversation that the prompts of this session belong to. */
    scope: RuntimeInteractionScope;
    /** Opening message of the session. */
    prompt: string;
    /**
     * Budget for the whole session, in milliseconds.
     *
     * @defaultValue `120000`
     */
    timeoutMs?: number;
    /**
     * How long each prompt waits for the reply of the user, in milliseconds; capped at `timeoutMs`.
     *
     * @defaultValue `30000`
     */
    interactionTimeoutMs?: number;
  }, emit: (event: RuntimeDialogEvent) => void): Promise<{
    /** The final reply of the Agent. */
    text: string;
    /** Identifier of the runtime that ran the session. */
    runtimeId: string;
    /** How the interaction ended. */
    interaction: 'answered' | 'auto-deny' | 'timed-out';
  }>;
  /**
   * Submits the answer of the user to a pending prompt.
   *
   * @param context - call context; must carry the `workspaceId` that raised the prompt
   * @param input - the answer; `requestId`, `scope` and `kind` must match a pending prompt raised by the same account
   * @param key - idempotency key; resubmitting the same key with the same answer is a no-op, while a different answer for the same prompt is a conflict
   * @returns confirmation that the answer was forwarded to the Agent and recorded
   * @throws {AppError} RUNTIME_INTERACTION_FORBIDDEN - `context` carries no `workspaceId`
   * @throws {AppError} RUNTIME_INTERACTION_NOT_FOUND - no pending prompt matches `requestId` for this account and scope, the prompt has expired, or its kind differs from `kind`
   * @throws {AppError} RUNTIME_INTERACTION_REPLY_CONFLICT - a different answer was already submitted for the prompt
   * @throws {AppError} RUNTIME_INTERACTION_REPLY_UNCONFIRMED - the same answer was submitted earlier but its acknowledgement is still pending; retry with the same key
   * @throws {AppError} RUNTIME_INTERACTIVE_PROVIDER_FAILED - the Agent server rejected the answer
   * @remarks
   * Idempotency: retries reuse the same `key`; an identical retry returns success without resending the answer.
   * Caller: `packages/core/optimization/application/skill-generator.ts`, `apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts`.
   * REST: `POST /v1/platform/agent/respond`, which accepts `generator` scopes only.
   */
  reply(context: CallContext, input: InteractionReply, key: string): Promise<{ success: true }>;
}

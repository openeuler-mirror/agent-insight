/**
 * Defines the contract of the interactive Skill generator: chat sessions, attachments, workspace files, and publication.
 *
 * @packageDocumentation
 */
import type { InteractionReply, RuntimePrompt } from '../../foundation/agent-runtime/interfaces/interactive-service';
import type { RuntimeDialogEvent } from '../../foundation/agent-runtime/interfaces/interactive-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { SkillFiles } from './skill-optimization-service';

/**
 * Model and scenario of a generation.
 */
export interface GeneratorSettings {
  /** Model configuration to use; `null` selects the active configuration of the account, or the agent runtime when there is none. */
  modelConfigId: string | null;
  /** `general` for any topic; `ops` asks for checks, risks, and verification steps. */
  scenario: 'general' | 'ops';
  /** `true` to search the web for the first 400 characters of the message and to add the results to the prompt. */
  webSearchEnabled: boolean;
}

/**
 * Entry of the generator session list.
 */
export interface GeneratorSummary {
  /** Session id. */
  id: string;
  /** Title of the session. */
  title: string;
  /** Time of the last change as an ISO 8601 string. */
  updatedAt: string;
}

/**
 * One generation session with its messages and file draft.
 */
export interface GeneratorSession extends GeneratorSummary {
  /** Settings of the latest generation; the defaults for a new session. */
  settings: GeneratorSettings;
  /** Requests and results of the session, oldest first; at most 128 messages. */
  messages: {
    /** Message id. */
    id: string;
    /** `user` for a request and `agent` for the generated result. */
    role: 'user' | 'agent';
    /** Text of the request, or the content of `SKILL.md` for a result. */
    content: string;
  }[];
  /** Files of the draft. */
  files: {
    /** Absolute path below `/workspace`. */
    path: string;
    /** Text of the file. */
    content: string;
  }[];
}

/**
 * Metadata of one attachment of a session.
 */
export interface GeneratorAttachment {
  /** Name of the attachment; unique within the session. */
  name: string;
  /** Size of the attachment in bytes. */
  size: number;
  /** Label of the attachment below `attachments/`. */
  relPath: string;
  /** Media type as supplied by the uploader. */
  mime: string;
  /** Upload time in Unix milliseconds. */
  mtimeMs: number;
}

/**
 * One attachment to upload.
 */
export interface GeneratorAttachmentInput {
  /** File name without directories. */
  name: string;
  /** Media type of the attachment. */
  mime: string;
  /** Content of the attachment; must be UTF-8 text. */
  bytes: Uint8Array;
}

/**
 * Metadata of one file or directory of the workspace.
 */
export interface GeneratorFileInfo {
  /** Absolute path below `/workspace`. */
  path: string;
  /** Last segment of the path; `workspace` for the root. */
  name: string;
  /** `true` for a directory. */
  isDirectory: boolean;
  /** Size of the file in bytes; 0 for a directory. */
  size: number;
  /** `text/plain` for files and `inode/directory` for directories. */
  mimeType: string;
  /** Time of the last change as an ISO 8601 string. */
  modified_at: string;
  /** Creation time as an ISO 8601 string; equals `modified_at` for directories. */
  created_at: string;
}

/**
 * Entry of a directory listing.
 */
export interface GeneratorFileEntry {
  /** Name of the entry. */
  name: string;
  /** Absolute path below `/workspace`. */
  path: string;
  /** `file` or `dir`. */
  type: 'file' | 'dir';
  /** Size of the file in bytes; 0 for a directory. */
  size: number;
  /** Time of the last change as an ISO 8601 string. */
  modified_at: string;
}

/**
 * A question or permission request raised during a generation.
 */
export interface GeneratorInteraction {
  /** Permission or question event that the agent runtime raised. */
  event: RuntimePrompt;
  /** Resolves to `true` once the reply was recorded; `false` after a timeout or a cancellation. */
  answered: Promise<boolean>;
}

/**
 * Outcome of a generation.
 *
 * @remarks
 * `done` means that the draft was updated; `text` then names the updated file. `cancelled` means that the generation was stopped and carries no text.
 */
export type GeneratorCompletion = { mode: 'done' | 'cancelled'; text?: string };

/**
 * Handle on a running or replayed generation.
 *
 * @remarks
 * The member with `completion` and `events` is returned for a new generation; `events` streams the dialog events until `completion` settles. The member with `text` and `done` is returned only by the mock implementation.
 * `cancel()` stops the generation of this process without waiting for the result.
 */
export type GeneratorChat =
  | { interaction?: GeneratorInteraction; cancel(): void; text: string; done: Promise<'done' | 'cancelled'> }
  | { cancel(): void; completion: Promise<GeneratorCompletion>; events?: AsyncIterable<RuntimeDialogEvent> };

/**
 * Result of publishing a session as a Skill.
 */
export interface GeneratorPublication {
  /** Published Skill; its name is derived from the session title and the session id. */
  skill: { name: string };
  /** Version that was created by the publication. */
  version: { version: number };
  /** `true` when the Skill did not exist before the publication. */
  isNewSkill: boolean;
}

/**
 * Generates Skills in a chat and manages the workspace of each session.
 *
 * @remarks
 * Scope: sessions belong to the principal that created them; a session of another principal, or a context of another project, is reported as not found.
 * State: a session holds messages, a file draft, and attachments; at most one generation runs per session at a time.
 * Caller: `apps/server/src/controllers/optimization/skill-optimization.ts`, `apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts`.
 */
export interface SkillGeneratorService {
  /**
   * Lists the generator sessions of the caller.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @returns the sessions ordered by descending time of the last change; at most 256
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-sessions?kind=generator`.
   */
  list(context: CallContext): Promise<GeneratorSummary[]>;
  /**
   * Opens a generator session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param title - title of the new session; at most 120 characters at the REST entry
   * @param key - idempotency key; the same key with the same title returns the session that was opened earlier
   * @returns the new session, or the session that was opened earlier with the same key
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the key was already used to open a session with another title
   * @remarks
   * Idempotency: without a key every call opens a new session.
   * REST: `POST /v1/projects/{projectId}/optimization/skill-generator/sessions`.
   * @example
   * ```ts
   * import type { SkillGeneratorService } from './skill-generator-service';
   * import type { CallContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: SkillGeneratorService;
   * declare const context: CallContext;
   *
   * const session = await service.open(context, 'Release notes Skill', 'open-1');
   * console.log(session.id);
   * ```
   */
  open(context: CallContext, title: string, key?: string): Promise<GeneratorSession>;
  /**
   * Returns a session with its messages and files.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @returns the session; file paths start with `/workspace/`
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`.
   */
  read(context: CallContext, id: string): Promise<GeneratorSession>;
  /**
   * Renames a session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param title - new title; at most 120 characters at the REST entry
   * @returns the renamed session
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @remarks
   * REST: `PATCH /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`.
   */
  rename(context: CallContext, id: string, title: string): Promise<GeneratorSession>;
  /**
   * Deletes a session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @returns a promise that resolves once the session is deleted
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @remarks
   * Deletion: a generation of the session that runs in this process is stopped.
   * REST: `DELETE /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`.
   */
  remove(context: CallContext, id: string): Promise<void>;
  /**
   * Starts a generation for a session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param message - request of the user; at most 32768 characters at the REST entry
   * @param key - idempotency key; the same key with the same message and settings replays the earlier result
   * @param settings - model and scenario of the generation; the settings of the session are used when absent
   * @returns the chat of the generation; `completion` resolves with the outcome and rejects with the error of the generation
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - a generation of the session is still running, or the key was reused with another message or settings
   * @remarks
   * Acceptance: only the errors above are thrown; every other failure rejects `completion`.
   * Idempotency: only the 64 most recent generations of a session can be replayed.
   * Cancellation: after the call returns, the generation is controlled by `cancel()` and by `stop`, not by `context.signal`.
   * REST: `POST /v1/projects/{projectId}/optimization/skill-generator/chat`.
   */
  start(context: CallContext, id: string, message: string, key?: string, settings?: GeneratorSettings): Promise<GeneratorChat>;
  /**
   * Records the reply to a question or permission request of a generation.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param input - the reply; `input.requestId` names the event that is answered and `input.scope.kind` must be `generator`
   * @param key - idempotency key of the reply; the same key with the same reply is accepted again
   * @returns a confirmation once the reply was recorded
   * @throws {ApplicationError} OPTIMIZATION_GENERATION_INTERACTION_UNAVAILABLE - no interactive agent runtime is configured
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the reply is not scoped to a generator session
   * @remarks
   * Errors: the codes of the agent runtime pass through unchanged, for example when no open request matches `input.requestId`.
   * REST: `POST /v1/platform/agent/respond`.
   */
  reply(context: CallContext, input: InteractionReply, key: string): Promise<{ success: true }>;
  /**
   * Stops the running generation of a session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @returns whether a generation was cancelled, and the id of that generation
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @remarks
   * REST: `POST /v1/projects/{projectId}/optimization/skill-generator/chat/stop`.
   */
  stop(context: CallContext, id: string): Promise<{ success: true; cancelled: boolean; runId?: string }>;
  /**
   * Lists the attachments of a session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @returns the metadata of every attachment
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-generator/attachments?threadId={id}`.
   */
  listAttachments(context: CallContext, id: string): Promise<GeneratorAttachment[]>;
  /**
   * Uploads text attachments to a session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param input - attachments to upload; between 1 and 32 files of at most 256 KiB each
   * @returns the metadata of the uploaded attachments
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the number of attachments is out of range, a name is invalid, or an attachment is too large
   * @throws {ApplicationError} OPTIMIZATION_GENERATION_ATTACHMENT_FORMAT - an attachment is not UTF-8 text or contains a NUL character
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - a generation is running, an attachment with the same name exists, or the session would hold more than 32 attachments
   * @remarks
   * REST: `POST /v1/projects/{projectId}/optimization/skill-generator/attachments`.
   */
  uploadAttachments(context: CallContext, id: string, input: readonly GeneratorAttachmentInput[]): Promise<GeneratorAttachment[]>;
  /**
   * Removes one attachment of a session.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param name - name of the attachment
   * @returns the metadata of the remaining attachments
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the session or the attachment does not belong to the caller
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - a generation of the session is still running
   * @remarks
   * REST: `DELETE /v1/projects/{projectId}/optimization/skill-generator/attachments?threadId={id}&name={name}`.
   */
  removeAttachment(context: CallContext, id: string, name: string): Promise<GeneratorAttachment[]>;
  /**
   * Lists the entries of a workspace directory.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param path - directory to list; `/workspace` or a path below it
   * @returns the direct children of the directory ordered by name
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the session or the directory does not exist
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the path is a file rather than a directory
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-generator/files/list?threadId={id}&path={path}`.
   */
  listFiles(context: CallContext, id: string, path: string): Promise<GeneratorFileEntry[]>;
  /**
   * Returns the metadata of one file or directory.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param path - file or directory to inspect; `/workspace` or a path below it
   * @returns the metadata of the file or directory
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the session or the path does not exist
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the path is malformed
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-generator/files/info?threadId={id}&path={path}`.
   */
  fileInfo(context: CallContext, id: string, path: string): Promise<GeneratorFileInfo>;
  /**
   * Reads one text file of the workspace.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param path - file to read; `/workspace` or a path below it
   * @returns the metadata of the file together with its UTF-8 content
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the session or the file does not exist
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the path is a directory
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-generator/files/content?threadId={id}&path={path}`.
   */
  readFile(context: CallContext, id: string, path: string): Promise<GeneratorFileInfo & { isText: true; encoding: 'utf8'; content: string }>;
  /**
   * Overwrites one text file of the workspace.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param path - file to overwrite; `/workspace` or a path below it
   * @param content - new content of the file; at most 256 KiB
   * @param previousModifiedAt - `modified_at` value that the caller read last; the save fails when the file changed since then
   * @returns the path, the new size in bytes, and the new modification time
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the file does not exist; this call does not create files
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - a generation of the session is still running, or the file changed since it was read
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the content contains a NUL character, is too large, or would make the draft exceed 1 MiB
   * @remarks
   * REST: `PUT /v1/projects/{projectId}/optimization/skill-generator/files/content`.
   */
  saveFile(context: CallContext, id: string, path: string, content: string, previousModifiedAt: string):
    Promise<{ path: string; saved: true; size: number; modified_at: string }>;
  /**
   * Downloads one file of the workspace.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @param path - file to download; `/workspace` or a path below it
   * @returns the content of the file as UTF-8 bytes
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the session or the file does not exist
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-generator/files/download?threadId={id}&path={path}`.
   */
  downloadFile(context: CallContext, id: string, path: string): Promise<Uint8Array>;
  /**
   * Downloads every file of the workspace as one archive.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @returns the files as an uncompressed ZIP archive without directory entries
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-generator/download/{id}`.
   */
  downloadSession(context: CallContext, id: string): Promise<Uint8Array>;
  /**
   * Returns the draft of a session as Skill files.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @returns the Skill name derived from the session title and the files keyed by relative path
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the draft is not a valid Skill, for example because `SKILL.md` is missing
   * @remarks
   * Caller: no production code calls this method at present.
   */
  snapshot(context: CallContext, id: string): Promise<{ name: string; files: SkillFiles }>;
  /**
   * Publishes the draft of a session as a new active version of a Skill.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param id - session id
   * @returns the Skill and the version that was created
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no session with this id belongs to the caller
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - a generation of the session is still running
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the draft is not a valid Skill, for example because `SKILL.md` is missing
   * @remarks
   * Idempotency: publishing an unchanged draft again returns the version that was created earlier.
   * REST: `POST /v1/projects/{projectId}/optimization/skills/publish`.
   */
  publish(context: CallContext, id: string): Promise<GeneratorPublication>;
}

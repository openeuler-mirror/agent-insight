/**
 * Defines the contracts of the Skill library and the Skill optimization workflow, together with the data types they share.
 *
 * @packageDocumentation
 */
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';

/**
 * Outcome of an external verification of a Skill version.
 *
 * @remarks
 * A version that awaits external verification can be activated only once it was recorded as `passed`.
 */
export type ExternalVerificationResult = 'passed' | 'failed';

/**
 * External verification state of a Skill version.
 *
 * @remarks
 * The `{ status: 'pending' }` member describes a version that awaits its external verification.
 * The other member appears once a result was recorded: `verifiedAt` is an ISO 8601 UTC string, `verifiedBy` is the principal that recorded the result, and `note` is present only when a note was given.
 * The field is absent for versions that need no external verification.
 */
export type ExternalSkillVerification =
  | { status: 'pending' }
  | { status: ExternalVerificationResult; verifiedAt: string; verifiedBy: string; note?: string };

/**
 * One stored version of a Skill.
 */
export interface SkillVersionSummary {
  /** Number of the version; the first version of a Skill is 1. */
  version: number;
  /** Creation time as an ISO 8601 UTC string. */
  createdAt: string;
  /** Change log given when the version was stored; absent when none was given. */
  changeLog?: string;
  /** Set for a version published from an optimization candidate: `manual` for a manually confirmed candidate and `platform` for a platform-verified one. */
  optimizationVerification?: 'manual' | 'platform';
  /** State of the external verification; absent when the version needs none. */
  externalVerification?: ExternalSkillVerification;
}

/**
 * Identifies one stored version of a Skill.
 */
export interface SkillReference {
  /** Skill id; a UUID. */
  id: string;
  /** Number of the version as a decimal string. */
  revision: string;
  /** `sha256:` followed by the hexadecimal digest of the version files. */
  digest: string;
}

/**
 * A Skill of the library with all its versions.
 */
export interface SkillSummary {
  /** Name of the Skill. */
  name: string;
  /** Description from the frontmatter of `SKILL.md`; the name when the frontmatter has none. */
  description: string;
  /** Category from the frontmatter of `SKILL.md`; `general` when the frontmatter has none. */
  category: string;
  /** Version that readers get when they ask for no version. */
  activeVersion: number;
  /** `true` at present; no implementation returns `false`. */
  canManage: boolean;
  /** Enabled flag of the Skill; `false` removes the Skill from the sync manifest for devices. */
  isUploaded: boolean;
  /** Every version of the Skill, newest first. */
  versions: SkillVersionSummary[];
}

/**
 * Files of a Skill keyed by relative path; the values are UTF-8 text.
 */
export type SkillFiles = Readonly<Record<string, string>>;

/**
 * One version of a Skill with its main file and, on request, all files.
 */
export interface SkillVersionFiles {
  /** Name of the Skill. */
  name: string;
  /** Number of the returned version. */
  version: number;
  /** Number of the active version. */
  activeVersion: number;
  /** Reference to the returned version. */
  skill: SkillReference;
  /** Full text of `SKILL.md`. */
  content: string;
  /** Paths of every file of the version. */
  files: string[];
  /** Contents of every file keyed by path; present only when requested. */
  fileContents?: SkillFiles;
}

/**
 * Filters and paging of the Skill library.
 */
export interface SkillCatalogQuery {
  /** Name of the last Skill of the previous page; takes precedence over `page`. */
  cursor?: string;
  /** Case-insensitive substring matched against the name and the description. */
  search?: string;
  /** Exact category to list. */
  category?: string;
  /** Origin of the Skills to list; `all` lists every Skill. */
  source?: 'all' | 'uploaded' | 'generated';
  /** Number of the page, starting at 1; 1 when absent. */
  page?: number;
  /** Number of Skills per page; 20 when absent. */
  pageSize?: number;
}

/**
 * Workflow of a Skill as it was parsed from its content.
 */
export interface SkillWorkflowDefinition {
  /** Summary of the workflow. */
  summary: string;
  /** Steps of the workflow in order; at most 50. */
  steps: {
    /** Identifier of the step; unique within the workflow. */
    id: string;
    /** Name of the step. */
    name: string;
    /** Description of the step. */
    description: string;
    /** `action` for an operation, `decision` for a branch point, and `output` for a result. */
    type: 'action' | 'decision' | 'output';
    /** `true` when the step may be skipped. */
    isOptional?: boolean;
    /** Control flow the step takes part in; `required` is the default. */
    controlFlowType?: 'required' | 'conditional' | 'loop' | 'optional' | 'handoff';
  }[];
  /** Two-way branches of the workflow; at most 25. */
  branches?: {
    /** Condition that selects the branch. */
    condition: string;
    /** Step that runs when the condition holds. */
    trueStepId: string;
    /** Step that runs when the condition does not hold. */
    falseStepId: string;
  }[];
  /** Multi-way branches of the workflow; at most 25. */
  conditionalGroups?: {
    /** Identifier of the group. */
    id: string;
    /** Condition that selects the group. */
    condition: string;
    /** Branches of the group, each with its label and the steps it runs. */
    branches: { label: string; stepIds: string[] }[];
  }[];
  /** Loops of the workflow. */
  loopGroups?: {
    /** Identifier of the loop. */
    id: string;
    /** Condition that keeps the loop running. */
    loopCondition: string;
    /** Steps of the loop body. */
    bodyStepIds: string[];
    /** Fewest passes the loop is expected to make. */
    expectedMinCount?: number;
    /** Most passes the loop is expected to make. */
    expectedMaxCount?: number;
  }[];
}

/**
 * Stored workflow of a Skill version.
 *
 * @remarks
 * `parsed` is `false` when the version has no stored workflow. Otherwise `parsedAt` is the time of the last parsing as an ISO 8601 UTC string, `flow` is the workflow, and `mermaidCode` is the same workflow as a Mermaid flowchart.
 */
export type SkillFlow = { parsed: false } | {
  parsed: true;
  parsedAt: string;
  flow: SkillWorkflowDefinition;
  mermaidCode: string;
};

/**
 * Parses the workflow of a Skill from its content.
 *
 * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
 * @param content - text of the Skill to analyze
 * @returns the parsed workflow, or `undefined` when the content holds no recognizable workflow
 * @remarks
 * Caller: injected by the server into `SkillCatalogService.parseFlow`; absent when no model is configured.
 */
export type SkillFlowAnalyzer = (context: WorkspaceContext, content: string) => Promise<Extract<SkillFlow, { parsed: true }> | undefined>;

/**
 * Receipt of a call that stored a Skill version.
 */
export interface SkillVersionReceipt {
  /** Name of the Skill. */
  name: string;
  /** Number of the stored version. */
  version: number;
  /** Enabled flag of the Skill after the call. */
  isUploaded: boolean;
}

/**
 * Result of one enterprise Skill sync.
 */
export interface EnterpriseSkillSync {
  /** Number of Skills offered by the enterprise source. */
  totalSkills: number;
  /** Number of Skills that were stored or found unchanged. */
  successCount: number;
  /** Number of Skills that failed. */
  failedCount: number;
  /** One entry per Skill: the new version for a success, or the error for a failure. */
  results: ({ skillName: string; success: true; version: number } |
    { skillName: string; success: false; error: { code: string; error_id: string; request_id: string; message: string; retryable: boolean } })[];
}

/**
 * Manages the Skills of the library and their versions.
 *
 * @remarks
 * Scope: calls are limited to the project of the deployment; a context of another project or workspace is rejected with `PROJECT_FORBIDDEN`.
 * State: a Skill is addressed by its name and a version by its number; every stored change appends a version.
 * Caller: `apps/server/src/controllers/optimization/skill-optimization.ts`, `packages/core/observation/application/skill-sync-manifest.ts`, `packages/core/evaluation/application/workbench-native.ts`.
 */
export interface SkillCatalogService {
  /**
   * Returns the state of the enterprise Skill sync.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @returns `enabled` when an enterprise source is configured, `isSyncing` while a sync runs, and the `lastResult` once a sync finished
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/sync-enterprise`.
   */
  getEnterpriseSync(context: CallContext): Promise<{ enabled: boolean; isSyncing: boolean; lastResult?: EnterpriseSkillSync }>;
  /**
   * Imports the Skills of the enterprise source into the library.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @returns the result of the sync with one entry per Skill
   * @throws {ApplicationError} OPTIMIZATION_ENTERPRISE_PROVIDER_REQUIRED - no enterprise source is configured
   * @throws {ApplicationError} OPTIMIZATION_ENTERPRISE_SYNC_IN_PROGRESS - another sync is still running
   * @throws {ApplicationError} OPTIMIZATION_ENTERPRISE_PROVIDER_FAILED - the enterprise endpoint cannot be reached or returns an invalid response; retryable
   * @throws {ApplicationError} PROJECT_FORBIDDEN - `context` belongs to another project or workspace
   * @remarks
   * Idempotency: every Skill is keyed by its id, version, name, and content digest, so an unchanged Skill gets no new version.
   * Cancellation: honors `context.signal` while fetching the Skills; a cancelled download is recorded as a failed entry.
   * REST: `POST /v1/projects/{projectId}/optimization/skills/sync-enterprise`.
   */
  syncEnterprise(context: CallContext): Promise<EnterpriseSkillSync>;

  /**
   * Lists the Skills of the library.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param query - filters and paging of the list
   * @returns one page: the Skills, the name to pass as the next `cursor`, and the counts and page numbers of the whole result
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills`.
   */
  listSkills(context: CallContext, query: SkillCatalogQuery): Promise<{
    items: SkillSummary[]; nextCursor?: string; total: number; page: number; pageSize: number; pages: number;
  }>;
  /**
   * Returns one Skill with all its versions and the files of one version.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param previewVersion - number of the version whose files are listed; the active version when absent or 0
   * @returns the Skill; `files` holds the path, the size in bytes, and the executable flag of every file of the previewed version
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the previewed version does not exist
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/by-name?name={name}&previewVersion={previewVersion}`.
   */
  getSkill(context: CallContext, name: string, previewVersion?: number): Promise<SkillSummary & {
    files: { path: string; size: number; executable: boolean }[];
  }>;
  /**
   * Returns usage figures for every version of a Skill.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @returns for every version its summary, the `usage` of the last 7 days, the daily call `trend` over 14 days, and up to 30 `executions`; `successRate` is in percent and `p95Latency` in milliseconds
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill does not exist
   * @throws {ApplicationError} OPTIMIZATION_USAGE_PROJECTION_REQUIRED - the deployment has no usage projection
   * @throws {ApplicationError} OPTIMIZATION_USAGE_SCAN_LIMIT - more than 2000 Traces belong to the Skill
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/{name}/versions`.
   */
  versionStatistics(context: CallContext, name: string): Promise<{ versions: (SkillVersionSummary & {
    usage: { calls7d: number; agents: number; successRate: number | null; p95Latency: number | null };
    trend: number[]; executions: unknown[];
  })[] }>;
  /**
   * Lists the recorded runs of a Skill.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version to list runs for; every version when absent
   * @param page - page size and the cursor of the previous page; 50 runs per page when absent
   * @returns the runs ordered by descending creation time, with their total count and the cursor of the next page
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` or `page.cursor` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @throws {ApplicationError} OPTIMIZATION_USAGE_PROJECTION_REQUIRED - the deployment has no usage projection
   * @throws {ApplicationError} OPTIMIZATION_USAGE_SCAN_LIMIT - more than 2000 Traces belong to the Skill
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/logs?skill={name}&version={version}`.
   */
  listLogs(context: CallContext, name: string, version?: number, page?: { cursor?: string; limit: number }): Promise<{ items: unknown[]; total: number; nextCursor?: string }>;
  /**
   * Returns one version of a Skill.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version to read
   * @param includeFiles - `true` to include the contents of every file in `fileContents`
   * @returns the version with the full text of `SKILL.md` and the list of files
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}?includeFiles={includeFiles}`.
   * @example
   * ```ts
   * import type { SkillCatalogService } from './skill-optimization-service';
   * import type { CallContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: SkillCatalogService;
   * declare const context: CallContext;
   *
   * const version = await service.getVersion(context, 'release-notes', 1, false);
   * console.log(version.content.length);
   * ```
   */
  getVersion(context: CallContext, name: string, version: number, includeFiles: boolean): Promise<SkillVersionFiles>;
  /**
   * Returns one text file of a version.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version that holds the file
   * @param path - relative path of the file within the Skill
   * @returns the text of the file and its size in bytes; `truncated` is always `false` because a file is limited to 256 KiB when it is stored
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` or `path` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill, the version, or the file does not exist
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/files/{path}`.
   */
  getFile(context: CallContext, name: string, version: number, path: string): Promise<{ isText: true; content: string; size: number; truncated: boolean }>;
  /**
   * Stores the files of a Skill as a new version.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param files - files of the new version keyed by relative path; a non-blank `SKILL.md` is required and at most 128 files of 256 KiB each are accepted
   * @param activate - `true` to make the new version the active version
   * @param origin - `uploaded` or `generated`; stored only for a new Skill and `uploaded` when absent
   * @param operationKey - idempotency key; 1 to 256 visible ASCII characters
   * @returns the receipt of the stored version; the version is 1 for a new Skill
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name`, `files`, or `operationKey` is malformed
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the key was already used for another request, or the version number would exceed its limit
   * @remarks
   * Idempotency: the same `operationKey` with the same name, files, activation, and origin returns the earlier receipt.
   * REST: `POST /v1/projects/{projectId}/optimization/skills/upload`.
   */
  storeSkill(context: CallContext, name: string, files: SkillFiles, activate: boolean, origin?: 'uploaded' | 'generated', operationKey?: string): Promise<SkillVersionReceipt>;
  /**
   * Appends a version whose `SKILL.md` is replaced by the given content.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param content - new text of `SKILL.md`; non-blank and at most 256 KiB
   * @param changeLog - change log stored with the version
   * @param operationKey - idempotency key; 1 to 256 visible ASCII characters
   * @returns the receipt of the appended version; the version is not activated
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name`, `content`, or `operationKey` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill does not exist
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the key was already used for another request
   * @remarks
   * Idempotency: the same `operationKey` with the same content and change log returns the earlier receipt.
   * REST: `POST /v1/projects/{projectId}/optimization/skills/{name}/versions`.
   */
  createVersion(context: CallContext, name: string, content: string, changeLog?: string, operationKey?: string): Promise<SkillVersionReceipt>;
  /**
   * Appends a version only when its content differs from every earlier version.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param input - the content generator and the change log of the version
   * @returns the receipt of the appended version, or of the earlier version that holds the same content
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed or `renderContent` returns an invalid `SKILL.md`
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill does not exist and `createIfMissing` is not set
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the version number would exceed its limit
   * @remarks
   * Idempotency: versions are compared by content, so an unchanged version is stored once.
   */
  storeVersionedSkill(context: CallContext, name: string, input: {
    /** Returns the content of `SKILL.md` for a version number; the same number must always give the same content. */
    renderContent(version: number): string;
    /** Change log stored with a new version. */
    changeLog: string;
    /** `true` to create the Skill with version 1 when it does not exist. */
    createIfMissing?: boolean;
  }): Promise<SkillVersionReceipt>;
  /**
   * Makes one version of a Skill the active version.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version to activate
   * @returns the receipt of the activated version
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @throws {ApplicationError} OPTIMIZATION_VERIFICATION_REQUIRED - the version awaits external verification or failed it
   * @remarks
   * REST: `POST /v1/projects/{projectId}/optimization/skills/{name}/activate`.
   */
  activateVersion(context: CallContext, name: string, version: number): Promise<SkillVersionReceipt>;
  /**
   * Records the outcome of an external verification.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the verified version
   * @param result - outcome of the verification
   * @param note - remark stored with the outcome; at most 2000 characters
   * @returns the updated version
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name`, `result`, or `note` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the version was not published for external verification, or `failed` is recorded for the active version
   * @remarks
   * Idempotency: recording a result again overwrites the earlier one.
   * REST: `POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/verification`.
   */
  recordExternalVerification(context: CallContext, name: string, version: number,
    result: ExternalVerificationResult, note?: string): Promise<SkillVersionSummary>;
  /**
   * Turns the enabled flag of a Skill on or off.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param enabled - new value of the flag; `false` removes the Skill from the sync manifest for devices
   * @returns a promise that resolves once the flag is changed
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill does not exist
   * @remarks
   * REST: `POST /v1/projects/{projectId}/optimization/skills/{name}/toggle`.
   */
  toggleSkill(context: CallContext, name: string, enabled: boolean): Promise<void>;
  /**
   * Deletes a Skill with every version.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @returns a promise that resolves once the Skill is deleted
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill does not exist
   * @remarks
   * REST: `DELETE /v1/projects/{projectId}/optimization/skills?name={name}`.
   */
  deleteSkill(context: CallContext, name: string): Promise<void>;
  /**
   * Deletes one version of a Skill.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version to delete
   * @returns a promise that resolves once the version is deleted
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the version is the active version
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @remarks
   * REST: `DELETE /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}`.
   */
  deleteVersion(context: CallContext, name: string, version: number): Promise<void>;
  /**
   * Downloads one version of a Skill.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version to download
   * @returns the files of the version as an uncompressed ZIP archive without directory entries
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/download`.
   */
  downloadVersion(context: CallContext, name: string, version: number): Promise<Uint8Array>;
  /**
   * Returns the stored workflow of a version without parsing it again.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version
   * @returns the stored workflow, or `parsed: false` when the version was never parsed
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow`.
   */
  getFlow(context: CallContext, name: string, version: number): Promise<SkillFlow>;
  /**
   * Parses the workflow of a version again and stores it.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - Skill name; 1 to 128 characters, starting with a letter or a digit
   * @param version - number of the version
   * @returns the parsed workflow with its Mermaid code
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `name` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill or the version does not exist
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the version changed while it was parsed
   * @throws {ApplicationError} OPTIMIZATION_FLOW_INPUT_TOO_LARGE - `SKILL.md` exceeds 32000 bytes
   * @throws {ApplicationError} OPTIMIZATION_FLOW_MODEL_RESULT_INVALID - the model returned a workflow that violates the rules
   * @throws {ApplicationError} OPTIMIZATION_FLOW_STEPS_NOT_FOUND - the content holds no ordered steps to fall back to
   * @remarks
   * Cancellation: honors `context.signal` once the model analysis finished.
   * REST: `POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow`.
   */
  parseFlow(context: CallContext, name: string, version: number): Promise<SkillFlow>;
}

/**
 * File set of a Skill draft.
 */
export interface SkillDraft {
  /** Summary of the change; at most 1024 characters. */
  summary: string;
  /** Complete file set of the draft. */
  files: SkillFiles;
  /** Not read or written by the implementation at present. */
  resolvedIssueIds?: string[];
  /** Not read or written by the implementation at present. */
  appliedPlanItemIds?: string[];
}

/**
 * Result of the static check of a Skill draft.
 */
export interface SkillDraftVerification {
  /** Files that the draft omitted and that were restored from the baseline. */
  restoredPaths: string[];
  /** Paths below `scripts/`, `references/`, or `assets/` that `SKILL.md` refers to but the draft lacks. */
  missingReferences: string[];
  /** Number of high-severity findings of the static check. */
  blockingFindings: number;
}

/**
 * One draft of an optimization run.
 */
export interface SkillIteration extends SkillDraft {
  /** Number of the iteration, starting at 1. */
  draftNumber: number;
}

/**
 * Entry of the optimization session list.
 */
export interface OptimizationSessionSummary {
  /** Session id. */
  id: string;
  /** Title of the session. */
  title: string;
  /** Name of the Skill that is optimized. */
  skillName: string;
  /** Version the optimization started from. */
  baseVersion: number;
  /** Time of the last change as an ISO 8601 string. */
  updatedAt: string;
}

/**
 * One optimization session with its messages, iterations, and diagnosis.
 */
export interface OptimizationSession extends OptimizationSessionSummary {
  /** Messages of the session in order. */
  messages: {
    /** Message id. */
    id: string;
    /** `user` for a request and `agent` for a result. */
    role: 'user' | 'agent';
    /** Text of the message. */
    content: string;
    /** Static check of the draft that the message reports. */
    verification?: SkillDraftVerification;
  }[];
  /** Drafts produced by the optimization runs. */
  iterations: SkillIteration[];
  /** Diagnosis that the optimization started from; present when the session has one. */
  diagnosisSource?: DiagnosisOptimizationSource;
  /** Not produced at present. */
  diagnosisRun?: DiagnosisOptimizationRun;
}

/**
 * Diagnosis that an optimization started from.
 */
export interface DiagnosisOptimizationSource {
  /** Id of the diagnosis. */
  id: string;
  /** Workbench that holds the diagnosis. */
  workbenchId: string;
  /** Constraints that the optimization must respect. */
  constraints?: string;
  /** Experiment that produced the source Trace of the diagnosis. */
  experimentId?: string;
}

/**
 * One finding of a diagnosis that an optimization works on.
 */
export interface DiagnosisOptimizationFinding {
  /** Index of the finding within the diagnosis. */
  index: number;
  /** Code of the finding. */
  code?: string;
  /** Traces that support the finding, each with the artifact that holds the evidence. */
  evidence?: readonly { traceId?: string; artifact: { id: string; revision: string; digest: string } }[];
}

/**
 * One event of an optimization run.
 *
 * @remarks
 * `tool` records a tool call with its path and status. `files` lists the files that were added, updated, or removed. `verification` reports the static check of a draft.
 * `behavior` reports the behavioral retest as `running`, as `completed` with the retest result, as `skipped` with a reason, or as `failed` with an error.
 * `sequence` numbers the events of a run, starting at 1.
 */
export type DiagnosisOptimizationEvent =
  | { kind: 'tool'; sequence: number; tool: string; path?: string; status: 'completed' | 'error' }
  | { kind: 'files'; sequence: number; files: { path: string; change: 'added' | 'updated' | 'removed' }[] }
  | { kind: 'verification'; sequence: number; verification: SkillDraftVerification }
  | { kind: 'behavior'; sequence: number; status: 'running' }
  | { kind: 'behavior'; sequence: number; status: 'completed'; result: CandidateRetest }
  | { kind: 'behavior'; sequence: number; status: 'skipped'; reason: 'no-source' | 'static-check-failed' | 'team-required' }
  | { kind: 'behavior'; sequence: number; status: 'failed'; error: import('../../foundation/common/errors/safe-error').ApiError };

/**
 * A background run that turns a diagnosis into a Skill candidate.
 */
export interface DiagnosisOptimizationRun {
  /** Id of the run. */
  id: string;
  /** State of the run; `queued` and `running` are transient. */
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  /** Events of the run in order; at most 2048. */
  events: DiagnosisOptimizationEvent[];
  /** Candidate that the run produced. */
  candidateId?: string;
  /** Error of a failed run. */
  error?: import('../../foundation/common/errors/safe-error').ApiError;
}

/**
 * Changes that can be applied to a plan item.
 *
 * @remarks
 * Not read or written by the implementation at present.
 */
export type PlanItemUpdate = {
  /** New route of the item. */
  route?: 'core' | 'reference' | 'backlog';
  /** New status of the item. */
  status?: 'pending' | 'dismissed' | 'deferred';
  /** How a conflict around the item was resolved. */
  conflictResolution?: string;
};

/**
 * One planned change of an optimization plan.
 */
export interface PlanItem {
  /** Identifier of the item. */
  id: string;
  /** Position of the item in the plan. */
  rank: number;
  /** Title of the planned change. */
  title: string;
  /** Where the change belongs: `core`, `reference`, or `backlog`. */
  route: NonNullable<PlanItemUpdate['route']>;
  /** State of the item; `applied` marks a change that was carried out. */
  status: NonNullable<PlanItemUpdate['status']> | 'applied';
  /** Why the change is proposed. */
  rationale?: string;
  /** File the change applies to; `null` when it applies to no single file. */
  targetFile?: string | null;
  /** Finding that led to the item. */
  sourceFinding?: DiagnosisOptimizationFinding;
}

/**
 * Plan of the changes that an optimization proposes.
 */
export interface OptimizationPlan {
  /** Identifier of the plan. */
  id: string;
  /** `applied` once the plan was carried out. */
  status: 'draft' | 'applied';
  /** Planned changes in order. */
  items: PlanItem[];
}

/**
 * Result of publishing a candidate.
 */
export interface SkillPublication {
  /** Skill after the publication; its active version is unchanged. */
  skill: SkillSummary;
  /** Version that was created by the publication. */
  version: SkillVersionSummary;
}

/**
 * Points to one finding of a diagnosis.
 */
export type SourcePointRef = {
  /** Id of the diagnosis. */
  diagnosisId: string;
  /** Index of the finding within the diagnosis. */
  findingIndex: number;
};

/** Existing workflows can still contain saved findings from before diagnosis references were required. */
export interface SourceFinding {
  /** Team member execution that the finding refers to; present for findings derived from a team run. */
  team?: { member: string; traceId: string; spanId: string; executionSpanId?: string; subjectId?: string;
    rootTraceId?: string; revision?: string; caseCount?: number };
  /** Experiment that produced the source Trace; kept for findings saved before diagnosis references were required. */
  experimentId?: string;
  /** Name of that experiment; kept for older findings. */
  experimentName?: string;
  /** Diagnosis that holds the finding. */
  diagnosisId?: string;
  /** Index of the finding within the diagnosis. */
  findingIndex?: number;
  /** Traces that support the finding. */
  traceIds?: string[];
  /** Evidence that the finding rests on. */
  basis?: string;
  /** Creation time of the diagnosis as an ISO 8601 string. */
  reviewedAt?: string;
  /** `existing` reuses the source Trace; `generate` produces a new one. */
  traceSource?: 'existing' | 'generate';
  /** Id derived from the content of the finding. */
  id: string;
  /** First line of the finding description, or its code. */
  title: string;
  /** Test cases the finding belongs to; empty outside case diagnoses. */
  caseIds: string[];
  /** Change that the finding asks for. */
  change: string;
  /** Category of the finding. */
  category: string;
  /** Digest derived from the content of the finding. */
  digest: string;
}

/**
 * Device that re-executes the test cases of one source experiment.
 */
export interface TraceVerificationTarget {
  /** Experiment that produced the source Trace. */
  sourceExperimentId: string;
  /** Agent that executes the test cases; must match the device. */
  agent: string;
  /** Device that runs the execution. */
  executionTarget: string;
  /** Model to use; must be supported by the device. */
  model?: string;
  /** Timeout of one execution in seconds; between 30 and 300. */
  agentTimeoutSeconds: number;
}

/**
 * Settings of a verification of a candidate against its source experiments.
 */
export interface VerificationSettings {
  /** Experiments whose results are verified; exactly the source experiments of the candidate. */
  sources: string[];
  /** One target per experiment that needs a new Trace. */
  traceTargets?: TraceVerificationTarget[];
  /** Maximum number of optimization rounds. */
  maxRounds: number;
  /** Inclusive minimum per evaluator. New requests default to 80. Only legacy saved plans omit it. */
  scoreThreshold?: number;
  /** Pass rate in percent at which the optimization may stop early. */
  goal: number;
  /** `true` to stop as soon as `goal` is reached. */
  early: boolean;
  /** Number of rounds without improvement after which the optimization stops; 0 disables the limit. */
  patience: number;
  /** `true` to keep rounds with regressions from becoming the best round. */
  protect: boolean;
}

/**
 * Scores of one verification over a set of test cases.
 */
export interface VerificationScore {
  /** Test cases that did not pass. */
  failedCaseIds?: string[];
  /** Cases with lost evaluator passes or lower qualifying scores. May overlap with regressed. */
  protectedDrops?: number;
  /** Number of test cases. */
  total: number;
  /** Test cases that passed in the source experiment. */
  initial: number;
  /** Test cases that pass now. */
  passed: number;
  /** Test cases that passed before and fail now. */
  regressed: number;
  /** Test cases that failed before and pass now. */
  improved: number;
}

/**
 * Scores and draft of one optimization round.
 */
export interface VerificationRound extends VerificationScore {
  /** Summary of the draft of the round. */
  summary: string;
  /** Number of the round, starting at 1. */
  round: number;
  /** One score per source experiment, with the experiment that produced it. */
  experiments: (VerificationScore & { sourceExperimentId: string; experimentId: string; protectedCaseIds?: string[] })[];
}

/**
 * Optimization of a candidate over several verified rounds.
 */
export interface ExperimentOptimization {
  /** Findings that the optimization works on. */
  points: SourceFinding[];
  /** Settings of the verification; present once a verification was requested. */
  settings?: VerificationSettings;
  /** Rounds that were completed. */
  rounds: VerificationRound[];
  /** Number of the best round; absent when no round qualified. */
  bestRound?: number;
  /** Why the optimization stopped: `limit` when the rounds were used up, `goal` when the goal was reached, and `stalled` when patience ran out. */
  stop?: 'limit' | 'goal' | 'stalled';
  /** Round that is running and the experiments it has started. */
  current?: { round: number; ids: string[] };
}

/**
 * A proposed change to a Skill that is verified before it is published.
 */
export interface SkillCandidate {
  /** Optimization rounds of the candidate; present for an experiment-based candidate. */
  workflow?: ExperimentOptimization;
  /** `manual` for a candidate confirmed by a person and `platform` for a candidate verified by experiments. */
  verificationMode?: 'manual' | 'platform';
  /** Time of the manual confirmation as an ISO 8601 string. */
  manuallyVerifiedAt?: string;
  /** `true` when a person may confirm the candidate without a retest. */
  canConfirmManually?: boolean;
  /** `true` when an interrupted verification may be requested again. */
  canRetryVerification?: boolean;
  /** Identifier of the candidate. */
  id: string;
  /** Version of the Skill the candidate is based on. */
  baseVersion: number;
  /** Label of the candidate version, such as `v3-candidate`. */
  candidateVersionLabel: string;
  /** Summary of the change. */
  summary: string;
  /** State of the candidate; `retesting` is derived while a retest runs. */
  status: 'pending_retest' | 'retesting' | 'retest_passed' | 'retest_failed' | 'manual_verified' | 'published' | 'abandoned' | 'optimization_failed';
  /** Creation time as an ISO 8601 string. */
  createdAt?: string;
  /** `true` when the candidate has a source experiment that a retest can compare with. */
  hasRetestableSource: boolean;
  /** `true` when the candidate was derived from a team run; retesting it or retrying its verification from this candidate is rejected with `TEAM_RETEST_REQUIRED`. */
  requiresTeamRetest?: boolean;
  /** Diagnosis that the candidate was proposed from. */
  sourceDiagnosisId?: string;
  /** Static check of the candidate draft. */
  verification?: SkillDraftVerification;
  /** Experiment that produced the source Trace. */
  sourceExperimentId?: string;
  /** Latest behavioral retest of the candidate. */
  retest?: CandidateRetest;
  /** Version that was created when the candidate was published. */
  publishedVersion?: number;
  /** Error of a failed optimization or retest. */
  error?: import('../../foundation/common/errors/safe-error').ApiError;
  /** Changed files; only paths whose content differs from the baseline are listed. */
  diff: { path: string; before?: string; after?: string }[];
}

/**
 * Result of a behavioral retest of a candidate.
 */
export interface CandidateRetest {
  /** Experiment that re-executed the test cases; `null` for a static check without a source experiment. */
  experimentId: string | null;
  /** Score of the source version; between 0 and 100 for a static check. */
  sourceScore: number;
  /** Score of the candidate; between 0 and 100 for a static check. */
  candidateScore: number;
  /** `true` when the candidate scored at least the source version. */
  passed: boolean;
}

/**
 * Findings of a diagnosis that an optimization uses.
 */
export interface DiagnosisFindingSelection {
  /** Indexes of the findings to use; every finding when absent. */
  readonly findings: readonly number[];
  /** Constraints that the optimization must respect; at most 8000 characters. */
  readonly constraints?: string;
}

/**
 * Plan of a retest of a candidate.
 *
 * @remarks
 * `score_only` scores the outputs that the given evidence holds, without executing anything. `execute_then_score` re-executes both versions on the given device before scoring.
 */
export type SkillRetestPlan = {
  /** Test cases to compare the versions with. */
  dataset: SkillReference;
  /** Evaluators that score the outputs; an evaluator with a configuration is rejected. */
  evaluators: { key: string; version: string; config?: SkillReference }[];
} & (
  | { mode: 'score_only'; evidence: { caseId: string; evidence: { traceId?: string; artifact: SkillReference } }[] }
  | { mode: 'execute_then_score'; executionTarget: string }
);

/**
 * A Skill optimization plan that was started from the diagnosis of a team run.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/optimization/skill-optimization.ts` through `SkillOptimizationService.listTeamPlans`.
 */
export interface TeamOptimizationPlan {
  /** Identifier of the plan. */
  id: string;
  /** Name of the Skill that the plan optimizes. */
  name: string;
  /** Version of the Skill that the plan starts from. */
  version: number;
  /** Stored baseline of the Skill. */
  skill: SkillReference;
  /** Findings that the plan works on and the constraints that it respects. */
  selection: DiagnosisFindingSelection;
  /** Time of the last update as an ISO 8601 string. */
  updatedAt: string;
}

/**
 * Proposes changes to a Skill as candidates, verifies them, and publishes the ones that pass.
 *
 * @remarks
 * Scope: candidates belong to the caller and to one Skill version; a candidate of another caller or Skill is reported as not found.
 * State: a candidate moves from `pending_retest` through a retest or a manual confirmation to `published` or `abandoned`; the optional methods exist only when the server wires the experiment optimization.
 * Caller: `apps/server/src/controllers/optimization/skill-optimization.ts`.
 */
export interface SkillOptimizationService {
  /**
   * Lists the team optimization plans that were started from one diagnosis.
   *
   * @param context - call context; carries the caller identity and the project scope
   * @param diagnosisId - diagnosis that the plans were started from
   * @returns the plans of the diagnosis in which every item refers to a finding
   * @remarks
   * Available only when the server wires the optimization session records.
   * Caller: `apps/server/src/controllers/optimization/skill-optimization.ts`.
   * REST: `GET /v1/projects/{projectId}/optimization/team-plans?diagnosisId={diagnosisId}`.
   */
  listTeamPlans?(context: CallContext, diagnosisId: string): Promise<TeamOptimizationPlan[]>;
  /**
   * Creates a candidate from findings of experiments.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param asset - Skill version to improve; `id`, `revision`, and `digest` must match the stored version
   * @param points - findings to work on; between 1 and 30
   * @param constraints - requirements the change must respect
   * @param key - idempotency key; the same key with the same input returns the earlier candidate
   * @param verificationMode - `manual` or `platform`; derived from the findings when absent
   * @returns the id of the new candidate; its status is `pending_retest`
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `points` is empty, holds more than 30 entries, or contains a malformed reference
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill version does not exist
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the digest of `asset` differs from the stored version
   * @throws {ApplicationError} OPTIMIZATION_SOURCE_CHANGED - the key was reused with another input, or a finding no longer refers to the Skill version
   * @throws {ApplicationError} OPTIMIZATION_VERIFICATION_BLOCKED - the draft has blocking findings, lacks referenced files, or equals the baseline
   * @remarks
   * Errors: codes of the evaluation and model modules pass through unchanged.
   * REST: `POST /v1/projects/{projectId}/optimization/candidates`.
   */
  proposeFromExperiments?(context: WorkspaceContext, asset: SkillReference, points: SourcePointRef[],
    constraints: string | undefined, key: string, verificationMode?: SkillCandidate['verificationMode']): Promise<{ id: string }>;
  /**
   * Confirms a candidate by hand instead of a retest.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - name of the Skill the candidate belongs to
   * @param id - candidate id
   * @returns the candidate with the status `manual_verified`
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - the files of the candidate are not a valid Skill
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no candidate with this id belongs to the Skill
   * @throws {ApplicationError} OPTIMIZATION_CANDIDATE_STATE_CONFLICT - the candidate may not be confirmed by hand, or it changed while it was checked
   * @remarks
   * Idempotency: a candidate that is already manually confirmed is returned unchanged.
   * REST: `POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/confirm-manual`.
   */
  confirmManualVerification?(context: CallContext, name: string, id: string): Promise<SkillCandidate>;
  /**
   * Queues the verification of a candidate against its source experiments.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param id - candidate id
   * @param settings - experiments, targets, and stopping rules of the verification
   * @param key - idempotency key; the same key with the same input returns the earlier job
   * @param files - files that replace the draft of the candidate; only read when the verification is first queued
   * @returns the id of the background job; the result is written to the candidate
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `settings` or `files` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the candidate does not exist or has no experiment workflow
   * @throws {ApplicationError} OPTIMIZATION_SOURCE_CHANGED - the candidate is not waiting for a retest, or its diagnosis or sources no longer match
   * @throws {ApplicationError} OPTIMIZATION_VERIFICATION_BLOCKED - the replaced draft has blocking findings, lacks referenced files, or equals the baseline
   * @remarks
   * Errors: codes of the evaluation module pass through unchanged, for example when the key is reused with another request.
   * REST: `POST /v1/projects/{projectId}/optimization/candidates/{id}/retests`.
   */
  verifyFromExperiments?(context: WorkspaceContext, id: string, settings: VerificationSettings, key: string, files?: SkillFiles): Promise<{ id: string }>;
  /**
   * Creates a candidate from the findings of a diagnosis.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param diagnosisId - id of the diagnosis
   * @param asset - Skill version to improve; `id`, `revision`, and `digest` must match the stored version
   * @param key - idempotency key; the same key with the same input returns the earlier candidate
   * @param selection - findings of the diagnosis to use; every finding when absent
   * @returns the id of the new candidate; its status is `pending_retest`
   * @throws {ApplicationError} OPTIMIZATION_INVALID_REQUEST - `selection` is malformed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill version or the diagnosis does not exist
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the digest of `asset` differs from the stored version
   * @throws {ApplicationError} OPTIMIZATION_CANDIDATE_STATE_CONFLICT - the diagnosis has no finding, the draft equals the baseline, a selected finding does not match the Skill version, or the key was reused with another input
   * @throws {ApplicationError} OPTIMIZATION_CANDIDATE_OUTPUT_INVALID - the model did not return a valid Skill draft
   * @remarks
   * Errors: codes of the evaluation, diagnosis, and model modules pass through unchanged.
   * REST: `POST /v1/projects/{projectId}/optimization/candidates`.
   * @example
   * ```ts
   * import type { SkillOptimizationService, SkillReference } from './skill-optimization-service';
   * import type { CallContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: SkillOptimizationService;
   * declare const context: CallContext;
   * declare const asset: SkillReference;
   *
   * const candidate = await service.proposeFromDiagnosis(context, 'diagnosis-1', asset, 'proposal-1');
   * console.log(candidate.id);
   * ```
   */
  proposeFromDiagnosis(context: CallContext, diagnosisId: string, asset: SkillReference, key: string,
    selection?: DiagnosisFindingSelection): Promise<{ id: string }>;
  /**
   * Queues a retest of a candidate with an explicit plan.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param candidateId - candidate id
   * @param plan - data set, evaluators, and mode of the retest
   * @param key - idempotency key; the same key with the same plan returns the earlier job
   * @returns the id of the background job
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the candidate does not exist
   * @throws {ApplicationError} OPTIMIZATION_CANDIDATE_STATE_CONFLICT - the candidate holds an experiment workflow, is closed, has a running job, or changed before it was queued
   * @remarks
   * Errors: codes of the evaluation module pass through unchanged, for example when evidence is missing or the key is reused with another plan.
   * REST: `POST /v1/projects/{projectId}/optimization/candidates/{id}/retests`.
   */
  retestWithPlan(context: CallContext, candidateId: string, plan: SkillRetestPlan, key: string): Promise<{ id: string }>;

  /**
   * Downloads the files of a candidate.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - name of the Skill the candidate belongs to
   * @param version - version the candidate is based on
   * @param id - candidate id
   * @returns the files of the candidate as an uncompressed ZIP archive without directory entries
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the candidate does not exist, is closed, or is not based on the given version
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations?version={version}&downloadCandidate={id}`.
   */
  downloadCandidate(context: CallContext, name: string, version: number, id: string): Promise<Uint8Array>;
  /**
   * Lists the candidates of one Skill version.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - name of the Skill
   * @param version - version the candidates are based on
   * @param diagnosisId - only candidates proposed from this diagnosis; every candidate when absent
   * @returns the candidates ordered by descending creation time; at most 200
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill version does not exist
   * @remarks
   * REST: `GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations?version={version}&diagnosisId={diagnosisId}`.
   */
  listCandidates(context: CallContext, name: string, version: number, diagnosisId?: string): Promise<SkillCandidate[]>;
  /**
   * Lists the findings of past diagnoses that may feed an optimization.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param name - name of the Skill
   * @param version - version the findings must refer to
   * @param cursor - cursor of the previous page
   * @returns one page of findings; a page may be empty while a `nextCursor` is still given
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the Skill version does not exist
   * @remarks
   * Errors: codes of the diagnosis module pass through unchanged, for example when the cursor is malformed.
   * REST: `GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations?diagnosisPoints=true&version={version}&cursor={cursor}`.
   */
  listDiagnosisPoints?(context: WorkspaceContext, name: string, version: number, cursor?: string):
    Promise<{ points: SourceFinding[]; nextCursor?: string }>;
  /**
   * Retests a candidate against its source experiment, or by a static check when it has none.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - name of the Skill the candidate belongs to
   * @param id - candidate id
   * @returns the scores of both versions and whether the candidate passed
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no candidate with this id belongs to the Skill
   * @throws {ApplicationError} OPTIMIZATION_CANDIDATE_STATE_CONFLICT - the candidate holds an experiment workflow, a retest is already running, the candidate is closed, it has no retestable source, or it changed during the retest
   * @remarks
   * Cancellation: honors `context.signal` before every test case; executions that already started are not cancelled.
   * REST: `POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/retest`.
   */
  retestCandidate(context: CallContext, name: string, id: string): Promise<CandidateRetest>;
  /**
   * Publishes a verified candidate as a new version of the Skill.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - name of the Skill the candidate belongs to
   * @param id - candidate id
   * @returns the Skill and the version that was created; the version is not activated
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - the candidate or the Skill version does not exist
   * @throws {ApplicationError} OPTIMIZATION_STATE_CONFLICT - the version the candidate is based on changed
   * @throws {ApplicationError} OPTIMIZATION_CANDIDATE_STATE_CONFLICT - the candidate did not pass its verification, is abandoned, or changed before the publication
   * @remarks
   * Idempotency: a candidate that is already published returns its earlier result.
   * REST: `POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/publish`.
   */
  publishCandidate(context: CallContext, name: string, id: string): Promise<SkillPublication>;
  /**
   * Gives up a candidate.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param name - name of the Skill the candidate belongs to
   * @param id - candidate id
   * @returns the candidate with the status `abandoned`
   * @throws {ApplicationError} OPTIMIZATION_RESOURCE_NOT_FOUND - no candidate with this id belongs to the Skill
   * @throws {ApplicationError} OPTIMIZATION_CANDIDATE_STATE_CONFLICT - the candidate is already published
   * @remarks
   * Idempotency: abandoning a candidate again returns it unchanged.
   * REST: `POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/abandon`.
   */
  abandonCandidate(context: CallContext, name: string, id: string): Promise<SkillCandidate>;
}

/**
 * Catalog and optimization services of one Skill workspace.
 */
export type SkillOptimizationWorkspace = SkillCatalogService & SkillOptimizationService;

import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { observationError } from '../validation/observation-errors';
import type { TraceTagExecutionLookup } from '../interfaces/internal/trace-tags';
import type { ExecutionTag, TraceTag, TraceTagDraft, TraceTagService } from '../interfaces/trace-service';

type StoredTag = Omit<TraceTag, 'usageCount'>;

interface TagScope {
  readonly tags: Map<string, StoredTag>;
  readonly bindings: Map<string, Set<string>>;
}

function requireTag(scope: TagScope, id: string): StoredTag {
  const tag = scope.tags.get(id);
  if (!tag) throw observationError('TRACE_TAG_NOT_FOUND', 'not-found', 'Tag not found.');
  return tag;
}

function listBindings(scope: TagScope, executionId: string): readonly ExecutionTag[] {
  return [...(scope.bindings.get(executionId) ?? [])].map(tagId => {
    const { id, name, kind, color } = requireTag(scope, tagId);
    return { id, name, kind, color };
  });
}

function catalogItem(scope: TagScope, tag: StoredTag): TraceTag {
  let usageCount = 0;
  for (const ids of scope.bindings.values()) {
    if (ids.has(tag.id)) usageCount++;
  }
  return { ...tag, usageCount };
}

function ensureUnique(scope: TagScope, draft: TraceTagDraft, id?: string) {
  for (const tag of scope.tags.values()) {
    if (tag.id !== id && tag.kind === draft.kind && tag.name === draft.name) {
      throw observationError('TRACE_TAG_NAME_CONFLICT', 'conflict', 'A tag with this name and kind already exists.');
    }
  }
}

export function createTraceTagMock({ findExecution }: { findExecution: TraceTagExecutionLookup }): TraceTagService {
  const scopes = new Map<string, TagScope>();

  function findScope(context: WorkspaceContext): TagScope {
    const key = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let scope = scopes.get(key);
    if (!scope) {
      scope = { tags: new Map(), bindings: new Map() };
      scopes.set(key, scope);
    }
    return scope;
  }

  async function requireExecution(context: WorkspaceContext, executionId: string) {
    if (!await findExecution(context, executionId)) {
      throw observationError('TRACE_TAG_EXECUTION_NOT_FOUND', 'not-found', 'Execution not found.');
    }
  }

  function setBindings(scope: TagScope, executionId: string, ids: Set<string>) {
    if (ids.size > 0) scope.bindings.set(executionId, ids);
    else scope.bindings.delete(executionId);
    return listBindings(scope, executionId);
  }

  async function writeBindings(context: WorkspaceContext, executionId: string, tagIds: readonly string[], append: boolean) {
    await requireExecution(context, executionId);
    const scope = findScope(context);
    for (const id of tagIds) requireTag(scope, id);
    const ids = new Set(append ? scope.bindings.get(executionId) : undefined);
    for (const id of tagIds) ids.add(id);
    return setBindings(scope, executionId, ids);
  }

  return {
    async listTags(context) {
      const scope = findScope(context);
      return [...scope.tags.values()].map(tag => catalogItem(scope, tag));
    },
    async createTag(context, draft) {
      const scope = findScope(context);
      ensureUnique(scope, draft);
      const tag = { ...draft, id: randomUUID() };
      scope.tags.set(tag.id, tag);
      return catalogItem(scope, tag);
    },
    async updateTag(context, id, draft) {
      const scope = findScope(context);
      requireTag(scope, id);
      ensureUnique(scope, draft, id);
      const tag = { ...draft, id };
      scope.tags.set(id, tag);
      return catalogItem(scope, tag);
    },
    async deleteTag(context, id) {
      const scope = findScope(context);
      requireTag(scope, id);
      scope.tags.delete(id);
      for (const [executionId, bindings] of scope.bindings) {
        bindings.delete(id);
        if (bindings.size === 0) scope.bindings.delete(executionId);
      }
    },
    async findExecutionForTrace(context, traceId) {
      const trace = await findExecution(context, traceId);
      if (!trace) return undefined;
      const executionId = trace.traceId;
      return {
        executionId, traceId: trace.traceId, timestamp: trace.timestamp, status: 'unscored',
        input: trace.name, tags: listBindings(findScope(context), executionId),
      };
    },
    async listExecutionTags(context, executionId) {
      await requireExecution(context, executionId);
      return listBindings(findScope(context), executionId);
    },
    addExecutionTags(context, executionId, tagIds) {
      return writeBindings(context, executionId, tagIds, true);
    },
    replaceExecutionTags(context, executionId, tagIds) {
      return writeBindings(context, executionId, tagIds, false);
    },
    async removeExecutionTag(context, executionId, tagId) {
      await requireExecution(context, executionId);
      const scope = findScope(context);
      const ids = scope.bindings.get(executionId);
      if (!ids) return [];
      ids.delete(tagId);
      return setBindings(scope, executionId, ids);
    },
  };
}

import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { observationError } from '../validation/observation-errors';
import { buildVersionComparison, matchingVersionTrace, versionQuestion, versionTrace } from './observation-version-analysis';
import type { VersionAnalysisQuery } from '../interfaces/observation-version-service';
import { compareExecutions, matchesExecution, matchesSelector, readObservationPage, summarizeTraceFacet, summarizeTraceList } from './observation-browser-query';
import {
  aggregateFleetCollaboration, buildAgents, buildBreakdowns, buildDashboard, buildFleetAgent, buildReliability, buildTrends, groupAgentRecords, windowTime,
} from './observation-fleet';
import type { ObservationBrowserService, ObservedExecution, ObservedExecutionQuery } from '../interfaces/observation-browser-service';
import type { ExecutionTag, ObservationService, ObservationTraceDetail, TraceTagService } from '../interfaces/trace-service';

import { indexedExecutions, splitIndexedExecution } from './indexed-observation';
import type { ObservationRasService } from '../interfaces/observation-ras-service';
import type { TraceBrowserIndex } from './trace-browser-index';
import { applyExecutionAnnotation, type ExecutionAnnotation, type ExecutionAnnotationStore, type ExecutionCorrectionOutcome } from './execution-annotations';

type IndexedReader = Pick<ObservationService, 'getTraceDetail' | 'getNativeCollaboration'> & {
  listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number }): Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
};
type BatchTags = (context: WorkspaceContext, traceIds: readonly string[]) => Promise<ReadonlyMap<string, readonly ExecutionTag[]>>;
const archiveTraces = 2000;
const immutable = () => observationError('OBSERVATION_INDEXED_TRACE_READ_ONLY', 'unavailable',
  'Editing or deleting indexed Trace records is unavailable.');

export function createIndexedObservationBrowser({ observation, traceTags, readBindings, ras, annotations, saveFinalResult, readCorrections, removeExecutions, browserIndex, now = Date.now }: {
  browserIndex?: TraceBrowserIndex;
  observation: IndexedReader; traceTags: TraceTagService; readBindings: BatchTags; now?: () => number;
  ras?: Pick<ObservationRasService, 'summarizeTasks'>;
  annotations?: ExecutionAnnotationStore;
  saveFinalResult?: (context: WorkspaceContext, execution: ObservedExecution, result: string) => Promise<ExecutionAnnotation>;
  readCorrections?: (context: WorkspaceContext, ids: readonly string[]) => Promise<ReadonlyMap<string, ExecutionCorrectionOutcome>>;
  removeExecutions?: (context: WorkspaceContext, rows: readonly ObservedExecution[]) => Promise<number>;
}): ObservationBrowserService & {
  findByTaskIds(context: WorkspaceContext, taskIds: readonly string[]): Promise<ReadonlyMap<string, ObservedExecution>>;
  findUniqueByTaskIds(context: WorkspaceContext, taskIds: readonly string[]): Promise<ReadonlyMap<string, ObservedExecution | null>>;
} {
  async function projectAnnotations(context: WorkspaceContext, rows: ObservedExecution[], saved: ReadonlyMap<string, ExecutionAnnotation>) {
    const ids = [...new Set([...saved.values()].flatMap(item => item.rejudgeJobId ? [item.rejudgeJobId] : []))];
    const outcomes = ids.length ? await readCorrections?.(context, ids) : undefined;
    return rows.map(row => {
      const annotation = saved.get(row.executionId);
      return applyExecutionAnnotation(row, annotation, annotation?.rejudgeJobId ? outcomes?.get(annotation.rejudgeJobId) : undefined);
    });
  }

  async function annotate(context: WorkspaceContext, rows: ObservedExecution[]) {
    if (!annotations || !rows.length) return rows;
    const saved = await annotations.list(context, rows.map(row => row.executionId));
    return projectAnnotations(context, rows, saved);
  }

  async function observedRows(context: WorkspaceContext, id?: string) {
    if (id) {
      const identity = splitIndexedExecution(id);
      if (!identity) return { rows: [], truncated: false };
      try {
        const detail = await observation.getTraceDetail(context, identity.traceId);
        return { rows: await annotate(context, indexedExecutions(detail)), truncated: false };
      } catch (error) {
        if (error instanceof ApplicationError && error.definition.code === 'TRACE_NOT_FOUND') return { rows: [], truncated: false };
        throw error;
      }
    }
    let cursor: string | undefined = '';
    const rows: ObservedExecution[] = [];
    let seen = 0;
    while (cursor !== undefined && seen < archiveTraces) {
      context.signal?.throwIfAborted();
      const page = await observation.listIndexedTraceDetails(context, { cursor, limit: Math.min(50, archiveTraces - seen) });
      for (const detail of page.items) rows.push(...indexedExecutions(detail));
      seen += page.items.length;
      if (page.nextCursor === cursor) throw observationError('OBSERVATION_ARCHIVE_CURSOR_STALLED', 'unavailable', 'Could not read the indexed Trace page.');
      cursor = page.nextCursor;
    }
    return { rows: await annotate(context, rows), truncated: cursor !== undefined };
  }

  async function executions(context: WorkspaceContext, id?: string, filter: Parameters<TraceBrowserIndex['find']>[1] = {}) {
    if (browserIndex) return annotate(context, await browserIndex.find(context, {
      ...filter, ...(id && { traceId: splitIndexedExecution(id)?.traceId ?? id }),
    }));
    const { rows, truncated } = await observedRows(context, id);
    if (truncated) {
      throw observationError('OBSERVATION_ARCHIVE_SCAN_LIMIT', 'unavailable', 'Too many indexed Traces for this view. Use a specific Trace ID.');
    }
    return rows;
  }

  async function attachTags(context: WorkspaceContext, rows: readonly ObservedExecution[]) {
    const traces = [...new Set(rows.flatMap(row => row.traceId && !row.isSubagent ? [row.traceId] : []))];
    const tags = await readBindings(context, traces);
    return rows.map(row => ({ ...row, tags: row.traceId && !row.isSubagent ? tags.get(row.traceId) ?? [] : [] }));
  }

  async function attachRas(context: WorkspaceContext, rows: readonly ObservedExecution[]) {
    if (!ras || !rows.length) return rows;
    const ids = [...new Set(rows.flatMap(row => row.taskId ? [row.taskId] : []))];
    if (!ids.length) return rows;
    const summaries = await ras.summarizeTasks(context, ids);
    return rows.map(row => {
      const reported = row.taskId && Object.hasOwn(summaries, row.taskId) ? summaries[row.taskId] : undefined;
      if (!reported?.hasFault) return row;
      return { ...row, anomaly: 'abnormal' as const, faultType: reported.kinds[0], faultSeverity: reported.maxSeverity ?? undefined,
        faultRecovered: reported.recoveryOutcome === 'success' ? true : reported.recoveryOutcome === 'failed' ? false : undefined };
    });
  }

  function executionViews(items: readonly ObservedExecution[], fields?: 'light') {
    return items.map(record => {
      const { modelCalls: _modelCalls, toolCalls: _toolCalls, ...summary } = record;
      if (fields !== 'light') return summary;
      const { output: _output, userFeedback: _feedback, ...light } = summary;
      return light;
    });
  }

  async function versionRows(context: WorkspaceContext, query: VersionAnalysisQuery) {
    const tags = (await traceTags.listTags(context)).filter(tag => tag.kind === 'version');
    if (!tags.length) return [];
    const filtered = (await executions(context)).filter(row => matchingVersionTrace(row, query));
    const rows = await attachTags(context, filtered);
    return tags.map(tag => ({
      tag: { id: tag.id, name: tag.name, description: tag.description },
      rows: rows.filter(row => row.tags?.some(binding => binding.id === tag.id)).map(versionTrace)
        .sort((left, right) => right.timestamp.localeCompare(left.timestamp) || left.id.localeCompare(right.id)),
    }));
  }

  async function matchingExecutions(context: WorkspaceContext, query: ObservedExecutionQuery) {
    const rowsToCheck = await executions(context, query.traceId ?? query.executionId);
    const source = query.anomaly ? await attachRas(context, rowsToCheck) : rowsToCheck;
    // Label bindings change independently of immutable Trace data.
    const matches = source.filter(row => matchesExecution(row, { ...query, tagIds: undefined }));
    return query.tagIds?.length ? (await attachTags(context, matches)).filter(row => matchesExecution(row, query)) : matches;
  }

  return {
    async findUniqueByTaskIds(context, taskIds) {
      const requested = new Set(taskIds);
      const matches = new Map<string, ObservedExecution | null>();
      for (const row of await executions(context, undefined, { taskIds })) {
        if (!row.taskId || !requested.has(row.taskId)) continue;
        matches.set(row.taskId, matches.has(row.taskId) ? null : row);
      }
      return matches;
    },
    async findByTaskIds(context, taskIds) {
      const requested = new Set(taskIds);
      const matches = new Map<string, ObservedExecution>();
      for (const row of await executions(context, undefined, { taskIds })) {
        if (!row.taskId || row.isSubagent || !requested.has(row.taskId)) continue;
        const previous = matches.get(row.taskId);
        if (!previous || previous.timestamp < row.timestamp) matches.set(row.taskId, row);
      }
      return matches;
    },
    async compareVersions(context, query) {
      return buildVersionComparison(await versionRows(context, query), query.questionKey);
    },
    async listVersionTraces(context, tagId, query, limit) {
      const selected = (await versionRows(context, query)).find(item => item.tag.id === tagId);
      if (!selected) throw observationError('OBSERVATION_VERSION_NOT_FOUND', 'not-found', 'Version tag not found.');
      const traces = selected.rows.filter(row => !query.questionKey || versionQuestion(row.query) === query.questionKey);
      return { tag: selected.tag, total: traces.length, traces: traces.slice(0, limit) };
    },
    async getTraceListStatistics(context, query, includeFilterOptions) {
      if (browserIndex) return browserIndex.statistics(context, query, includeFilterOptions);
      return summarizeTraceList(await matchingExecutions(context, query), includeFilterOptions);
    },
    async listTraceFacetValues(context, query, column) {
      if (browserIndex) return browserIndex.facetValues(context, query, column);
      return summarizeTraceFacet(await matchingExecutions(context, query), column);
    },
    async listExecutions(context, query) {
      if (browserIndex) {
        const page = await browserIndex.page(context, query);
        const rows = await attachTags(context, await annotate(context, [...page.items]));
        return { ...page, items: executionViews(rows, query.fields) };
      }
      const rows = await matchingExecutions(context, query);
      rows.sort((left, right) => compareExecutions(left, right, query));
      const page = readObservationPage(context, rows, query, row => row.executionId, query.limit);
      return { ...page, items: executionViews(await attachTags(context, page.items), query.fields) };
    },
    async updateExecution(context, selector, patch) {
      if (!annotations) throw immutable();
      const byId = 'executionId' in selector ? selector.executionId : undefined;
      const rows = (await executions(context, byId, 'taskId' in selector ? { taskId: selector.taskId } : {}))
        .filter(row => matchesSelector(row, selector));
      if (!rows.length) throw observationError('OBSERVATION_RECORD_NOT_FOUND', 'not-found', 'Indexed execution not found.');
      if (rows.length > 1) throw observationError('OBSERVATION_RECORD_AMBIGUOUS', 'conflict', 'More than one execution matches. Use the execution ID.');
      const [row] = rows;
      let annotation: ExecutionAnnotation;
      if ('finalResult' in patch) {
        if (!saveFinalResult) throw observationError('OBSERVATION_REJUDGE_UNAVAILABLE', 'unavailable', 'Rejudging is unavailable.');
        annotation = await saveFinalResult(context, row, patch.finalResult.trim());
      } else {
        annotation = await annotations.patch(context, row.executionId, patch);
      }
      return (await projectAnnotations(context, [row], new Map([[row.executionId, annotation]])))[0];
    },
    async deleteExecutions(context, selector) {
      if (!removeExecutions) throw immutable();
      const byId = 'executionId' in selector ? selector.executionId : undefined;
      const rows = (await executions(context, byId, 'taskId' in selector ? { taskId: selector.taskId } : {}))
        .filter(row => matchesSelector(row, selector));
      if (!rows.length) throw observationError('OBSERVATION_RECORD_NOT_FOUND', 'not-found', 'Indexed execution not found.');
      return removeExecutions(context, rows);
    },
    async listAgents(context, query) {
      const from = query.from ? Date.parse(query.from) : -Infinity;
      const to = query.to ? Date.parse(query.to) : Infinity;
      const source = await executions(context, undefined, { timeFrom: query.from ? from : undefined, timeTo: query.to ? to : undefined,
        scope: query.agentType, ownership: query.agentOwnership });
      const rows = buildAgents(source.filter(row => Date.parse(row.timestamp) >= from && Date.parse(row.timestamp) < to), now())
        .filter(row => (!query.platform || row.platform === query.platform) && (!query.agentType || row.agentType === query.agentType) &&
          (!query.agentOwnership || row.agentOwnership === query.agentOwnership));
      rows.sort((left, right) => {
        const asc = (left.lastExecutedAt ?? '').localeCompare(right.lastExecutedAt ?? '');
        const ordered = query.sort === 'nameAsc' ? left.name.localeCompare(right.name) :
          query.sort === 'platformAsc' ? left.platform.localeCompare(right.platform) || left.name.localeCompare(right.name) :
          query.sort === 'lastExecutedAsc' ? asc : -asc;
        return ordered || left.id.localeCompare(right.id);
      });
      return readObservationPage(context, rows, query, row => row.id, 50);
    },
    async deleteAgent(context, id) {
      if (!removeExecutions) throw immutable();
      const group = groupAgentRecords(await executions(context)).find(([key]) => key === id);
      if (!group) throw observationError('OBSERVATION_RECORD_NOT_FOUND', 'not-found', 'Indexed Agent not found.');
      if (group[1].some(row => row.ownership === 'system')) {
        throw observationError('OBSERVATION_AGENT_SYSTEM_PROTECTED', 'forbidden', 'System Agents cannot be deleted.');
      }
      return removeExecutions(context, group[1]);
    },
    async getDashboard(context, { platform, agentOwnership }) {
      if (browserIndex) return browserIndex.dashboard(context, { platform, agentOwnership }, now());
      const rows = (await executions(context)).filter(row => !row.isSubagent);
      const available = [...new Set(rows.flatMap(row => row.platform ? [row.platform] : []))];
      return buildDashboard(rows.filter(row => (!platform || row.platform === platform) &&
        (!agentOwnership || agentOwnership === 'all' || row.ownership === agentOwnership)), now(), available);
    },
    async getFleetTrends(context, window) {
      return buildTrends((await executions(context, undefined, { scope: 'main' })).filter(row => !row.isSubagent), now(), window);
    },
    async getFleetBreakdowns(context, window) {
      const time = now();
      const from = time - windowTime[window];
      const { rows, truncated } = browserIndex
        ? { rows: await executions(context, undefined, { scope: 'main', timeFrom: from, timeTo: time + 1 }), truncated: false }
        : await observedRows(context);
      const eligible = rows.filter(row => row.traceId && !row.isSubagent && (row.spanCount ?? 0) > 1 && Date.parse(row.timestamp) >= from);
      const projections = [];
      const maxTraces = 24;
      const maxEvents = 100;
      let graphTruncated = truncated || eligible.length > maxTraces;
      {
        for (const row of eligible.slice(0, maxTraces)) {
          if (context.signal?.aborted) break;
          try {
            const graph = await observation.getNativeCollaboration(context, row.traceId!, { offset: 0, limit: maxEvents });
            graphTruncated ||= graph.nextOffset !== null;
            const names = new Map(graph.nodes.filter(node => node.traceResolution === 'resolved')
              .map(node => [node.sessionId, node.name]));
            projections.push(graph.automaticEvents.flatMap(event => {
              const start = names.get(event.fromSessionId);
              const end = names.get(event.toSessionId);
              return start && end ? [[start, end] as const] : [];
            }));
          } catch (error) {
            if (!(error instanceof ApplicationError) || error.definition.code !== 'TRACE_NOT_FOUND') throw error;
          }
        }
      }
      return buildBreakdowns(rows.filter(row => !row.isSubagent), time, window, aggregateFleetCollaboration(projections, graphTruncated));
    },
    async getFleetReliability(context, window, filter) {
      const time = now();
      const rows = (await executions(context, undefined, { scope: 'main', timeFrom: time - windowTime[window] }))
        .filter(row => !row.isSubagent && Date.parse(row.timestamp) >= time - windowTime[window]);
      return buildReliability(await attachRas(context, rows), time, window, filter);
    },
    async getFleetAgent(context, window, name) { return buildFleetAgent(await executions(context, undefined, { agentName: name }), now(), window, name); },
    async getTaskStats(context, taskId, framework) {
      const row = (await executions(context, undefined, { taskId })).find(item => item.taskId === taskId && (!framework || item.framework === framework));
      if (!row) return { found: false, task_id: taskId, upload_id: taskId };
      return {
        found: true, task_id: taskId, upload_id: row.executionId, framework: row.framework, model: row.model, timestamp: row.timestamp,
        tokens: row.tokens, input_tokens: row.inputTokens, output_tokens: row.outputTokens, latency: row.latencyMs,
        tool_call_count: row.toolCallCount, llm_call_count: row.llmCalls, tool_call_error_count: row.toolCallErrorCount, cost: row.cost,
      };
    },
  };
}

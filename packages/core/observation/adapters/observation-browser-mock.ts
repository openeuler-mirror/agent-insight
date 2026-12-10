import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { observationError } from '../validation/observation-errors';
import { buildVersionComparison, matchingVersionTrace, versionQuestion, versionTrace } from '../application/observation-version-analysis';
import type { VersionAnalysisQuery } from '../interfaces/observation-version-service';
import { compareExecutions, matchesExecution, matchesSelector, readObservationPage, summarizeTraceFacet, summarizeTraceList } from '../application/observation-browser-query';
import {
  aggregateFleetCollaboration, buildAgents, buildBreakdowns, buildDashboard, buildFleetAgent, buildReliability, buildTrends, groupAgentRecords, hour, windowTime,
} from '../application/observation-fleet';
import type { ObservationBrowserService, ObservedExecution, ObservedExecutionQuery } from '../interfaces/observation-browser-service';
import type { ObservationService, ObservationTraceSummary, TraceTagService } from '../interfaces/trace-service';

type Reader = Pick<ObservationService, 'listTraces'> & Partial<Pick<ObservationService, 'getTraceDetail' | 'getNativeCollaboration'>>;
interface MutableRun {
  row: ObservedExecution;
  judgeAt?: number;
}

const notFound = () => observationError('OBSERVATION_RECORD_NOT_FOUND', 'not-found', 'Managed observation record not found.');

function fixtureRows(initial: number, principal: string): ObservedExecution[] {
  const fixture: ObservedExecution = {
    executionId: 'mock-trace-diagnosis-execution', taskId: 'mock-trace-diagnosis-task',
    timestamp: new Date(initial - 0.3 * hour).toISOString(), platform: 'mock', framework: 'mock',
    agentName: 'Mock Agent', model: 'mock-observation-model', input: 'Demo task for Diagnosis',
    output: 'Task completed', status: 'failed', traceStatus: 'failed', ownership: 'user',
    isSubagent: false, anomaly: 'abnormal', traceUser: principal, sourceKind: 'mock',
    latencyMs: 2430, modelTimeMs: 1230, toolTimeMs: 520, inputTokens: 840, outputTokens: 140, tokens: 980, llmCalls: 2,
    toolCallCount: 3, toolCallErrorCount: 1, cost: .012, label: 'Demo',
    skills: ['sample-review'], agents: ['Mock Agent'], isAnswerCorrect: false, answerScore: 0.25,
  };
  return [
    fixture,
    { ...fixture, executionId: 'mock-observation-reviewed', taskId: 'mock-observation-reviewed-task',
      timestamp: new Date(initial - 2 * hour).toISOString(), input: 'Summarize the sample release notes',
      output: 'Three changes were detected.', status: 'passed', traceStatus: 'success', anomaly: 'normal',
      latencyMs: 780, modelTimeMs: 420, toolTimeMs: 190, inputTokens: 200, outputTokens: 80, tokens: 280, llmCalls: 1, toolCallCount: 1, toolCallErrorCount: 0,
      cost: .002, label: 'Release', isAnswerCorrect: true, answerScore: 1 },
    { ...fixture, executionId: 'mock-observation-background', taskId: 'mock-observation-background-task',
      timestamp: new Date(initial - 2 * 24 * hour).toISOString(), agentName: 'Mock Release Agent',
      subagentName: 'Mock Release Agent', subagentType: 'worker', input: 'Verify changes in release candidate',
      output: null, status: 'unscored', traceStatus: 'running', anomaly: 'detecting', ownership: 'system', isSubagent: true,
      agents: ['Mock Agent', 'Mock Release Agent'], model: 'mock-checker-model',
      latencyMs: 1200, modelTimeMs: 500, toolTimeMs: 360, inputTokens: 70, outputTokens: 40, tokens: 110, llmCalls: 1, toolCallCount: 1, toolCallErrorCount: 0,
      cost: .005, label: undefined, isAnswerCorrect: undefined, answerScore: undefined },
  ];
}

function fromTrace(trace: ObservationTraceSummary): ObservedExecution {
  return {
    executionId: trace.traceId, traceId: trace.traceId, traceRevision: trace.revision, timestamp: trace.timestamp,
    name: trace.name, input: trace.name, spanCount: trace.spanCount, agentName: trace.agentName,
    status: 'unscored', traceStatus: trace.status, anomaly: 'normal', ownership: 'user', isSubagent: false,
  };
}

export function createObservationBrowserMock({
  observation, traceTags, now = Date.now,
}: { observation: Reader; traceTags?: TraceTagService; now?: () => number }): ObservationBrowserService {
  const scopes = new Map<string, Map<string, MutableRun>>();

  function scope(context: WorkspaceContext) {
    const key = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let data = scopes.get(key);
    if (!data) {
      data = new Map(fixtureRows(now(), context.principalId).map(row => [row.executionId, { row }]));
      scopes.set(key, data);
    }
    for (const item of data.values()) {
      if (item.judgeAt !== undefined && now() >= item.judgeAt) {
        const success = Boolean(item.row.output?.trim());
        item.row = { ...item.row, status: success ? 'passed' : 'failed', isAnswerCorrect: success, answerScore: success ? 1 : 0 };
        item.judgeAt = undefined;
      }
    }
    return data;
  }

  async function observedRows(context: WorkspaceContext, traceId?: string) {
    let traces: readonly ObservationTraceSummary[];
    let truncated = false;
    if (traceId && /^[0-9a-f]{32}$/.test(traceId) && observation.getTraceDetail) {
      try { traces = [await observation.getTraceDetail(context, traceId)]; }
      catch (error) {
        if (error instanceof ApplicationError && error.definition.code === 'TRACE_NOT_FOUND') traces = [];
        else throw error;
      }
    } else {
      const page = await observation.listTraces(context, { limit: 200, cursor: '' });
      traces = page.items;
      truncated = Boolean(page.nextCursor);
    }
    const data = [...scope(context).values()].map(item => item.row);
    return { rows: [...data, ...traces.map(fromTrace)], truncated };
  }

  async function executions(context: WorkspaceContext, traceId?: string): Promise<ObservedExecution[]> {
    return (await observedRows(context, traceId)).rows;
  }

  async function listTags(context: WorkspaceContext, row: ObservedExecution) {
    if (!traceTags || !row.traceId) return row;
    try { return { ...row, tags: await traceTags.listExecutionTags(context, row.executionId) }; }
    catch (error) {
      if (error instanceof ApplicationError && error.definition.code === 'TRACE_TAG_EXECUTION_NOT_FOUND') return row;
      throw error;
    }
  }

  async function versionRows(context: WorkspaceContext, query: VersionAnalysisQuery) {
    if (!traceTags) return [];
    const tags = (await traceTags.listTags(context)).filter(tag => tag.kind === 'version');
    if (!tags.length) return [];
    const filtered = (await executions(context)).filter(row => matchingVersionTrace(row, query));
    const rows = await Promise.all(filtered.map(row => listTags(context, row)));
    return tags.map(tag => ({
      tag: { id: tag.id, name: tag.name, description: tag.description },
      rows: rows.filter(row => row.tags?.some(binding => binding.id === tag.id)).map(versionTrace)
        .sort((left, right) => right.timestamp.localeCompare(left.timestamp) || left.id.localeCompare(right.id)),
    }));
  }

  async function matchingExecutions(context: WorkspaceContext, query: ObservedExecutionQuery) {
    const source = await executions(context, query.traceId ?? query.executionId);
    // Label bindings change independently of immutable Trace data.
    const matches = source.filter(row => matchesExecution(row, { ...query, tagIds: undefined }));
    return query.tagIds?.length ? (await Promise.all(matches.map(row => listTags(context, row)))).filter(row => matchesExecution(row, query)) : matches;
  }

  return {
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
      return summarizeTraceList(await matchingExecutions(context, query), includeFilterOptions);
    },
    async listTraceFacetValues(context, query, column) {
      return summarizeTraceFacet(await matchingExecutions(context, query), column);
    },
    async listExecutions(context, query) {
      const rows = await matchingExecutions(context, query);
      rows.sort((left, right) => compareExecutions(left, right, query));
      const page = readObservationPage(context, rows, query, row => row.executionId, query.limit);
      const items = await Promise.all(page.items.map(async row => {
        const record = row.tags ? row : await listTags(context, row);
        if (query.fields !== 'light') return structuredClone(record);
        const { output: _output, userFeedback: _feedback, ...light } = record;
        return structuredClone(light);
      }));
      return { ...page, items };
    },
    async updateExecution(context, selector, patch) {
      const item = [...scope(context).values()].find(item => matchesSelector(item.row, selector));
      if (!item) throw notFound();
      if ('query' in patch) item.row = { ...item.row, input: patch.query };
      else if ('label' in patch) item.row = { ...item.row, label: patch.label };
      else if ('userFeedback' in patch) item.row = { ...item.row, userFeedback: structuredClone(patch.userFeedback) };
      else {
        item.row = { ...item.row, output: patch.finalResult, status: 'evaluating', isAnswerCorrect: undefined, answerScore: undefined };
        item.judgeAt = now() + 250;
      }
      return structuredClone(item.row);
    },
    async deleteExecutions(context, selector) {
      const state = scope(context);
      const rows = [...state.values()].filter(item => matchesSelector(item.row, selector));
      if (!rows.length) throw notFound();
      for (const { row } of rows) state.delete(row.executionId);
      return rows.length;
    },
    async listAgents(context, query) {
      const source = await executions(context);
      const from = query.from ? Date.parse(query.from) : -Infinity;
      const to = query.to ? Date.parse(query.to) : Infinity;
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
      const state = scope(context);
      const fixture = groupAgentRecords([...state.values()].map(item => item.row)).find(([key]) => key === id);
      if (!fixture) throw notFound();
      for (const row of fixture[1]) state.delete(row.executionId);
      return fixture[1].length;
    },
    async getDashboard(context, { platform, agentOwnership }) {
      const rows = await executions(context);
      const available = [...new Set(rows.flatMap(row => row.platform ? [row.platform] : []))];
      return buildDashboard(rows.filter(row => (!platform || row.platform === platform) &&
        (!agentOwnership || agentOwnership === 'all' || row.ownership === agentOwnership)), now(), available);
    },
    async getFleetTrends(context, window) { return buildTrends(await executions(context), now(), window); },
    async getFleetBreakdowns(context, window) {
      const { rows, truncated } = await observedRows(context);
      const time = now();
      const from = time - windowTime[window];
      const eligible = rows.filter(row => row.traceId && (row.spanCount ?? 0) > 1 && Date.parse(row.timestamp) >= from);
      const projections = [];
      const maxTraces = 24;
      const maxEvents = 100;
      let graphTruncated = truncated || eligible.length > maxTraces;
      if (observation.getNativeCollaboration) {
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
      if (rows.some(row => row.executionId === 'mock-observation-background' && Date.parse(row.timestamp) >= from)) {
        projections.push([['Mock Agent', 'Mock Release Agent'] as const]);
      }
      return buildBreakdowns(rows, time, window, aggregateFleetCollaboration(projections, graphTruncated));
    },
    async getFleetReliability(context, window, filter) { return buildReliability(await executions(context), now(), window, filter); },
    async getFleetAgent(context, window, name) { return buildFleetAgent(await executions(context), now(), window, name); },
    async getTaskStats(context, taskId, framework) {
      const row = (await executions(context)).find(item => item.taskId === taskId && (!framework || item.framework === framework));
      if (!row) return { found: false, task_id: taskId, upload_id: taskId };
      return {
        found: true, task_id: taskId, upload_id: row.executionId, framework: row.framework, model: row.model, timestamp: row.timestamp,
        tokens: row.tokens, input_tokens: row.inputTokens, output_tokens: row.outputTokens, latency: row.latencyMs,
        tool_call_count: row.toolCallCount, llm_call_count: row.llmCalls, tool_call_error_count: row.toolCallErrorCount, cost: row.cost,
      };
    },
  };
}

/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { createHash } from 'node:crypto';
import { normalizeLangfuseRequestMessages } from './langfuse-trace';
import type { ExecutionRecord } from '@/lib/storage/data-service';
import type { OtelTraceEvent } from '../types';
import type { OtelTraceAdapter } from './types';

function content(value: any): string | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') return value.trim() ? value : undefined;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function firstContent(...values: any[]): string | undefined {
  for (const value of values) {
    const text = content(value);
    if (text) return text;
  }
  return undefined;
}

function tokenTotal(event: OtelTraceEvent): number {
  return event.usage.total_tokens ||
    event.usage.input_tokens + event.usage.output_tokens + (event.usage.reasoning_tokens || 0);
}

function eventModel(event: OtelTraceEvent): string | undefined {
  const attrs = event.attributes || {};
  return firstContent(
    event.model,
    attrs['gen_ai.request.model'],
    attrs['llm.request.model'],
    attrs['llm.model_name'],
    attrs['gen_ai.response.model'],
  );
}

function isAgentContainer(event: OtelTraceEvent): boolean {
  if (event.kind === 'agent') return true;
  const attrs = event.attributes || {};
  const kind = String(attrs['openinference.span.kind'] || attrs['traceloop.span.kind'] || attrs['span.kind'] || '').toUpperCase();
  return kind === 'AGENT' || String(event.name || '').toLowerCase() === 'agent';
}

function explicitTraceLifecycle(events: OtelTraceEvent[]): { startedAt: Date; completedAt: Date } | undefined {
  const terminal = events.find((event) => (
    isAgentContainer(event)
    && (event.attributes?.['agent.insight.trace.completed'] === true
      || event.attributes?.['agent.insight.trace.completed'] === 'true')
  ));
  if (!terminal) return undefined;
  const startedAt = terminal.startTimeMs || Date.parse(terminal.receivedAt) || Date.now();
  return {
    startedAt: new Date(startedAt),
    completedAt: new Date(startedAt + Math.max(0, terminal.latencyMs || 0)),
  };
}

function toIso(value: number): string {
  return new Date(value || Date.now()).toISOString();
}

function nativeAgentName(event: OtelTraceEvent | undefined): string | undefined {
  for (const key of ['gen_ai.agent.name', 'agent.name', 'witty.agent.name']) {
    const value = event?.attributes?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function assistantInteraction(event: OtelTraceEvent, agentName: string): any {
  const attrs = event.attributes || {};
  const prompt = firstContent(attrs['gen_ai.prompt'], attrs['input.value'], attrs['db.statement']);
  const completion = firstContent(attrs['gen_ai.completion'], attrs['output.value'], attrs['db.result']);
  const created = event.startTimeMs || Date.parse(event.receivedAt) || Date.now();
  const completed = created + Math.max(0, event.latencyMs || 0);
  const interaction: any = {
    role: 'assistant',
    content: completion || '',
    spanId: event.spanId,
    parentSpanId: event.parentSpanId,
    traceId: event.traceId,
    name: event.name,
    model: eventModel(event),
    usage: {
      input_tokens: event.usage.input_tokens,
      output_tokens: event.usage.output_tokens,
      reasoning_tokens: event.usage.reasoning_tokens || undefined,
      total: event.usage.total_tokens,
    },
    timestamp: toIso(created),
    timeInfo: { created: toIso(created), completed: toIso(completed) },
    agent: agentName,
  };
  if (prompt) interaction.requestMessages = [{ role: 'user', content: prompt }];
  return interaction;
}

function toolCall(event: OtelTraceEvent): any {
  const attrs = event.attributes || {};
  const created = event.startTimeMs || Date.parse(event.receivedAt) || Date.now();
  const completed = created + Math.max(0, event.latencyMs || 0);
  const output = firstContent(attrs['output.value'], attrs['tool.output'], attrs['tool.result']);
  const outcome = String(attrs['tool.status'] || attrs['tool.outcome'] || '').toLowerCase();
  return {
    id: event.spanId,
    type: 'function',
    state: outcome === 'error' || outcome === 'failed' ? 'error' : 'success',
    function: {
      name: attrs['tool.name'] || event.name || 'tool',
      arguments: firstContent(attrs['tool.arguments'], attrs['input.value']) || JSON.stringify(attrs),
    },
    output,
    result: output,
    timing: { started_at: toIso(created), completed_at: toIso(completed) },
  };
}

// harbor-atif2otel 0.1.1 encoded the step and tool ordinal in sibling span IDs.
// Verify those IDs when replaying old uploads, even if their timestamps coincide.
function archivedOpenCodeParents(root: OtelTraceEvent, events: OtelTraceEvent[]) {
  const parents = new Map<string, string>();
  const ids = new Set(events.map(event => event.spanId));
  const trajectory = root.attributes['trajectory.id'];
  const seed = trajectory ? `${root.traceId}:${trajectory}` : root.traceId;
  const id = (suffix: string) => createHash('sha256').update(`${seed}:${suffix}`).digest('hex').slice(0, 16);
  for (let step = 0; step < events.length; step++) {
    const model = id(`llm:${step}`);
    if (!ids.has(model)) continue;
    for (let ordinal = 0; ; ordinal++) {
      const tool = id(`tool:${step}:${ordinal}`);
      if (!ids.has(tool)) break;
      parents.set(tool, model);
    }
  }
  return parents;
}

export function aggregateGenericOtelTraceEvents(sessionId: string, events: OtelTraceEvent[]): ExecutionRecord | null {
  const ordered = events.filter((event) => event.sessionId === sessionId);
  if (!ordered.length) return null;

  const bySpanId = new Map(ordered.filter(event => event.spanId).map(event => [event.spanId!, event]));
  const root = ordered.find(event => isAgentContainer(event) && !bySpanId.has(event.parentSpanId || ''))
    || ordered.find(event => !bySpanId.has(event.parentSpanId || ''));
  const primaryAgentName = ordered[0].serviceName === 'harbor'
    ? nativeAgentName(root) || 'unknown'
    : ordered[0].serviceName;
  const agentForEvent = (event: OtelTraceEvent): string => {
    if (event.serviceName !== 'harbor') return event.serviceName;
    const visited = new Set<OtelTraceEvent>();
    let current: OtelTraceEvent | undefined = event;
    while (current && !visited.has(current)) {
      const name = nativeAgentName(current);
      if (name) return name;
      visited.add(current);
      current = bySpanId.get(current.parentSpanId || '');
    }
    return primaryAgentName;
  };

  const openCodeAtif = root?.serviceName === 'harbor' && nativeAgentName(root) === 'opencode'
    && root.attributes['atif.schema_version'] ? root : undefined;
  const structuredTools = openCodeAtif || primaryAgentName === 'xiaoo';
  const taskText = firstContent(openCodeAtif?.attributes['input.value']);
  const interactions: any[] = [];
  if (openCodeAtif && taskText) interactions.push({
    role: 'user', content: taskText, agent: primaryAgentName, timestamp: toIso(openCodeAtif.startTimeMs),
  });
  const assistantBySpanId = new Map<string, any>();
  const toolEvents: OtelTraceEvent[] = [];
  for (const event of ordered) {
    if (event.kind === 'llm' && !(structuredTools && isAgentContainer(event))) {
      const interaction = assistantInteraction(event, agentForEvent(event));
      if (openCodeAtif) {
        interaction.requestMessages = normalizeLangfuseRequestMessages(event.attributes['input.value']);
      }
      interactions.push(interaction);
      if (event.spanId) assistantBySpanId.set(event.spanId, interaction);
    } else if (!structuredTools || event.kind === 'tool') {
      toolEvents.push(event);
    }
  }

  const archivedParents = openCodeAtif && toolEvents.some(event => !assistantBySpanId.has(event.parentSpanId || ''))
    ? archivedOpenCodeParents(openCodeAtif, ordered) : undefined;
  for (const event of toolEvents) {
    const call = toolCall(event);
    const parent = archivedParents?.get(event.spanId || '') || event.parentSpanId;
    const host = assistantBySpanId.get(parent || '') || (!structuredTools && interactions[interactions.length - 1]);
    if (host) {
      host.tool_calls = Array.isArray(host.tool_calls) ? [...host.tool_calls, call] : [call];
    } else {
      interactions.push({
        role: 'assistant',
        content: '',
        ...(structuredTools ? { trace_synthetic: true } : {}),
        agent: agentForEvent(event),
        timestamp: toIso(event.startTimeMs || Date.parse(event.receivedAt) || Date.now()),
        tool_calls: [call],
      });
    }
  }

  const usageEvents = ordered.filter((event) => tokenTotal(event) > 0);
  const nonContainers = usageEvents.filter((event) => !isAgentContainer(event));
  const countedUsage = ordered.some(isAgentContainer) && nonContainers.length ? nonContainers : usageEvents;
  const latencies = ordered.map((event) => event.latencyMs || 0).filter((value) => value > 0);
  const latency = ordered.some(isAgentContainer)
    ? Math.max(0, ...latencies)
    : latencies.reduce((sum, value) => sum + value, 0);
  const firstPrompt = interactions.find((interaction) => interaction?.requestMessages?.[0]?.content);
  const lastContent = [...interactions].reverse().find((interaction) => interaction?.content);
  const firstEvent = ordered[0];
  const modelEvent = ordered.find((event) => eventModel(event));
  const traceLifecycle = explicitTraceLifecycle(ordered);
  const skillEvents = ordered.filter((event) => typeof event.attributes?.['skill.name'] === 'string');
  const invokedSkills = skillEvents
    .map((event) => ({ name: String(event.attributes['skill.name']).trim(), version: null }))
    .filter((skill, index, list) => skill.name && list.findIndex((item) => item.name === skill.name) === index);
  const skillOrigins = skillEvents.flatMap((event) => {
    const skillName = String(event.attributes['skill.name'] || '').trim();
    const originRef = String(event.attributes['skill.origin_ref'] || '').trim();
    const clientId = String(event.attributes['agent.insight.client_id'] || '').trim();
    if (!skillName || !originRef || !clientId) return [];
    return [{
      skillName,
      skillVersion: null,
      clientId,
      platform: 'xiaoo',
      targetMode: 'execution_origin' as const,
      originRef,
      displayPath: String(event.attributes['skill.display_path'] || '').trim() || null,
    }];
  }).filter((origin, index, list) => list.findIndex((item) => item.skillName === origin.skillName) === index);
  const clientId = ordered.map((event) => String(event.attributes?.['agent.insight.client_id'] || '').trim()).find(Boolean);

  return {
    task_id: sessionId,
    query: taskText || firstPrompt?.requestMessages?.[0]?.content || 'OTel Session',
    ...(structuredTools && traceLifecycle && firstEvent.serviceName === 'harbor'
      ? { session_merge_strategy: 'snapshot-replace', ...(taskText ? { force_query_update: true } : {}) } : {}),
    framework: firstEvent.serviceName || 'unknown-service',
    model: modelEvent ? eventModel(modelEvent) || 'unknown' : 'unknown',
    tokens: countedUsage.reduce((sum, event) => sum + tokenTotal(event), 0),
    latency,
    final_result: lastContent?.content || '',
    timestamp: new Date(firstEvent.startTimeMs || Date.parse(firstEvent.receivedAt) || Date.now()),
    trace_started_at: traceLifecycle?.startedAt,
    trace_completed_at: traceLifecycle?.completedAt,
    label: firstEvent.serviceName || 'unknown-service',
    user: firstEvent.user || 'anonymous',
    ...(firstEvent.serviceName === 'harbor' && sessionId.startsWith('harbor:') ? {
      authenticated_ingest: ordered.every(event => event.authenticatedUser === true && event.user === firstEvent.user),
    } : {}),
    clientId: clientId || null,
    invokedSkills,
    invoked_skills: invokedSkills,
    skills: invokedSkills.map((skill) => skill.name),
    skill_origins: skillOrigins,
    interactions,
    agent: primaryAgentName,
    agentName: primaryAgentName,
    llm_call_count: ordered.filter((event) => event.kind === 'llm' && !isAgentContainer(event)).length,
    tool_call_count: toolEvents.length,
    tool_call_error_count: toolEvents.filter((event) => {
      const outcome = String(event.attributes?.['tool.status'] || event.attributes?.['tool.outcome'] || '').toLowerCase();
      return outcome === 'error' || outcome === 'failed';
    }).length,
    input_tokens: countedUsage.reduce((sum, event) => sum + event.usage.input_tokens, 0),
    output_tokens: countedUsage.reduce((sum, event) => sum + event.usage.output_tokens, 0),
    reasoning_tokens: countedUsage.reduce((sum, event) => sum + (event.usage.reasoning_tokens || 0), 0) || undefined,
  };
}

export const genericOtelTraceAdapter: OtelTraceAdapter = {
  id: 'generic',
  matches: () => true,
  aggregate: aggregateGenericOtelTraceEvents,
};

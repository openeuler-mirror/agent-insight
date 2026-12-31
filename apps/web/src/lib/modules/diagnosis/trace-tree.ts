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

import { formatDuration, type AgentEvent } from './trace-display/agent-trace';
import { buildFaultPathSteps, toRawTraceInteractions, type FailureTraceAnchor } from './trace-display/fault-path';
import type { TraceEvent } from './presentation';

export interface FaultTraceSource {
    timestamp: string;
    tool_call_error_count?: number | null;
    failures?: Failure[];
}

export interface Failure {
    failure_type: string;
    description: string;
    context?: string;
    recovery?: string;
    attribution?: string;
    attribution_reason?: string;
    step?: string;
    anchor_step_id?: string;
    trace_anchor?: FailureTraceAnchor;
}

export interface DiagnosticItem extends Failure {
    diagnostic_kind: FaultKind;
    diagnostic_source: 'analysis' | 'ingest' | 'evaluation';
    synthetic?: boolean;
}

type FaultKind = 'original';
type TraceStatus = 'ok' | 'error' | 'skipped' | 'running';

export interface TraceNodeItem {
    id: string;
    name: string;
    meta: string;
    time?: string;
    status: TraceStatus;
    detail?: string;
    step: number;
    kind?: AgentEvent['kind'] | 'agent' | 'system';
    tag?: string;
    faultRefs?: number[];
    matchReason?: string;
    depth?: number;
    rawText?: string;
    rawInput?: string;
    rawOutput?: string;
    interactionIndex?: number;
    toolCallId?: string;
    startedAt?: number;
    completedAt?: number;
    durationMs?: number;
}

export interface TreeTraceNode extends TraceNodeItem {
    children: TreeTraceNode[];
    parentId?: string;
}

export function buildDiagnosticItems(execution: FaultTraceSource, locale: string): DiagnosticItem[] {
    const original: DiagnosticItem[] = (execution.failures || []).map(failure => ({
        ...failure,
        diagnostic_kind: 'original',
        diagnostic_source: 'analysis',
    }));

    const toolErrorCount = execution.tool_call_error_count || 0;
    if (toolErrorCount > 0 && !isToolErrorCovered(original)) {
        original.push({
            failure_type: locale === 'zh' ? '工具调用错误' : 'Tool call error',
            description: locale === 'zh'
                ? `上传/采集阶段检测到 ${toolErrorCount} 次工具调用失败，但未生成更细的结构化 failure 记录。`
                : `The uploaded trace reported ${toolErrorCount} tool call error(s), but no detailed structured failure was generated.`,
            context: locale === 'zh'
                ? `tool_call_error_count=${toolErrorCount}`
                : `tool_call_error_count=${toolErrorCount}`,
            recovery: locale === 'zh'
                ? '建议打开完整执行链路查看失败工具的入参、输出和错误信息。'
                : 'Open the full trace to inspect the failed tool call input, output, and error details.',
            diagnostic_kind: 'original',
            diagnostic_source: 'ingest',
            synthetic: true,
        });
    }

    return original;
}

function isToolErrorCovered(items: DiagnosticItem[]): boolean {
    return items.some(item => {
        const text = normalizeSearchText([
            item.failure_type,
            item.description,
            item.context,
            item.step,
            item.trace_anchor?.kind,
        ].filter(Boolean).join(' '));
        return item.trace_anchor?.kind === 'tool' || /tool|工具|bash|command|exit code|stderr|非零/.test(text);
    });
}

export function buildFaultPath(execution: FaultTraceSource, interactions: unknown[], locale: string, diagnosticItems?: DiagnosticItem[]): TraceNodeItem[] {
    const startTime = Date.parse(execution.timestamp);
    const nodes: TraceNodeItem[] = buildFaultPathSteps(interactions || [], locale).map(step => ({
        id: step.id,
        name: step.name,
        meta: step.meta,
        time: step.startedAt && Number.isFinite(startTime) ? `+${formatDuration(step.startedAt - startTime)}` : (step.stepIndex === 1 ? '+0ms' : '—'),
        status: step.status,
        step: step.stepIndex,
        kind: step.kind,
        depth: step.depth,
        rawText: step.rawText,
        interactionIndex: step.interactionIndex,
        toolCallId: step.toolCallId,
        rawInput: step.rawInput,
        rawOutput: step.rawOutput,
        startedAt: step.startedAt,
        completedAt: step.completedAt,
        durationMs: step.startedAt != null && step.completedAt != null ? step.completedAt - step.startedAt : undefined,
    }));

    if (nodes.length === 0) {
        nodes.push({
            id: 'system:missing-trace',
            name: locale === 'zh' ? '链路详情缺失' : 'Trace unavailable',
            meta: locale === 'zh' ? '未找到可还原的 interactions，使用评测结果兜底展示。' : 'No interactions were available; showing evaluation fallback.',
            status: 'skipped',
            kind: 'system',
            step: 1,
        });
    }
    annotateFaultNodes(nodes, execution, locale, diagnosticItems);
    return nodes;
}

function annotateFaultNodes(nodes: TraceNodeItem[], execution: FaultTraceSource, locale: string, diagnosticItems?: DiagnosticItem[]) {
    const failures = (diagnosticItems || buildDiagnosticItems(execution, locale)).filter(item => item.diagnostic_kind === 'original');
    failures.forEach((failure, index) => {
        const ref = index + 1;
        const match = findBestFaultNode(nodes, failure);
        if (!match) return;
        match.node.status = 'error';
        match.node.faultRefs = [...(match.node.faultRefs || []), ref];
        match.node.matchReason = match.reason;
        match.node.tag = faultTag(failure, execution);
        match.node.detail = failure.description || failure.context || match.node.detail;
    });

    if (failures.length === 0 && (execution.tool_call_error_count || 0) > 0) {
        const node = [...nodes].reverse().find(n => n.kind === 'tool') || [...nodes].reverse().find(n => n.status !== 'skipped');
        if (node) {
            node.status = 'error';
            node.faultRefs = [1];
            node.matchReason = locale === 'zh' ? '根据工具错误计数定位到最近一次工具调用' : 'Matched to the latest tool call from tool error count';
            node.tag = 'TOOL_ERROR';
        }
    }
}

export function findBestFaultNode(nodes: TraceNodeItem[], failure: Failure): { node: TraceNodeItem; reason: string } | null {
    const anchor = failure.trace_anchor;
    if (anchor?.step_id) {
        const node = nodes.find(n => n.id === anchor.step_id);
        if (node) {
            return {
                node,
                reason: anchor.evidence || `后端锚定：${anchor.match_method}，置信度 ${Math.round(anchor.confidence * 100)}%`,
            };
        }
    }
    if (failure.anchor_step_id) {
        const node = nodes.find(n => n.id === failure.anchor_step_id);
        if (node) return { node, reason: '来自后端分析的候选步骤 ID' };
    }
    if (anchor?.step_index) {
        const node = nodes.find(n => n.step === anchor.step_index);
        if (node) return { node, reason: anchor.evidence || '来自后端分析的步骤编号' };
    }

    const text = normalizeSearchText([failure.failure_type, failure.description, failure.context, failure.recovery, failure.step].filter(Boolean).join(' '));
    const isOldInferenceStep = /推理判断|时间窗口匹配/i.test(failure.step || '');
    const stepMatch = !isOldInferenceStep ? String(failure.step || '').match(/第\s*(\d+)\s*步/i) : null;
    if (stepMatch) {
        const idx = Number(stepMatch[1]) - 1;
        if (nodes[idx]) return { node: nodes[idx], reason: '来自故障记录的步骤编号' };
    }

    const scored = nodes.map(node => {
        let score = 0;
        const raw = normalizeSearchText(node.rawText || `${node.name} ${node.meta}`);
        for (const token of tokenizeFaultText(text)) {
            if (raw.includes(token)) score += token.length > 4 ? 2 : 1;
        }
        if (/401|authentication|unauthori[sz]ed|api[_\s-]?key|认证|鉴权|权限/.test(text) && node.kind === 'llm') score += 8;
        if (/tool|工具|bash|command|exit code|stderr|非零/.test(text) && node.kind === 'tool') score += 7;
        if (/skill|技能|SKILL\.md/i.test(text) && node.kind === 'skill') score += 7;
        if (/timeout|超时|卡住/.test(text)) score += 3;
        return { node, score };
    }).sort((a, b) => b.score - a.score);

    if (scored[0]?.score > 0) {
        return { node: scored[0].node, reason: scored[0].score >= 7 ? '根据错误内容和节点类型匹配' : '根据错误上下文文本匹配' };
    }

    const lastMeaningful = [...nodes].reverse().find(n => n.kind === 'llm' || n.kind === 'tool' || n.kind === 'skill')
        || [...nodes].reverse().find(n => n.status !== 'skipped');
    if (lastMeaningful) {
        return { node: lastMeaningful, reason: '未找到精确锚点，回退到最后一个已执行关键节点' };
    }
    return null;
}

function faultTag(failure: Failure, execution: FaultTraceSource): string {
    const text = normalizeSearchText([failure.failure_type, failure.description, failure.context].filter(Boolean).join(' '));
    if (/401|authentication|unauthori[sz]ed|api[_\s-]?key|认证|鉴权/.test(text)) return 'CHAIN_ERROR · 401';
    if (/timeout|超时/.test(text)) return 'TIMEOUT';
    if (/permission|权限|denied/.test(text)) return 'PERMISSION';
    if (/tool|工具|exit code|stderr|非零/.test(text) || (execution.tool_call_error_count || 0) > 0) return 'TOOL_ERROR';
    return 'CHAIN_ERROR';
}

function normalizeSearchText(value: string): string {
    return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenizeFaultText(value: string): string[] {
    return Array.from(new Set(value.split(/[^a-z0-9_\-.]+/i).map(s => s.trim().toLowerCase()).filter(s => s.length >= 3))).slice(0, 12);
}

export function flatToTree(nodes: TraceNodeItem[]): { roots: TreeTraceNode[]; nodeMap: Map<string, TreeTraceNode> } {
    const roots: TreeTraceNode[] = [];
    const nodeMap = new Map<string, TreeTraceNode>();
    const stack: Array<TreeTraceNode | undefined> = [];
    for (const node of nodes) {
        const depth = node.depth ?? 0;
        const treeNode: TreeTraceNode = { ...node, children: [], parentId: undefined };
        nodeMap.set(node.id, treeNode);
        stack.length = depth;
        if (depth === 0) {
            roots.push(treeNode);
        } else {
            const parent = stack[depth - 1];
            if (parent) {
                parent.children.push(treeNode);
                treeNode.parentId = parent.id;
            } else {
                roots.push(treeNode);
            }
        }
        stack[depth] = treeNode;
    }
    return { roots, nodeMap };
}

export interface RunTreeSnapshot {
  team?: { agents: number; models: number; coverage?: string; nativeTraceId?: string };
  executionId: string;
  sourceExecutionIds?: string[];
  source: FaultTraceSource;
  interactions: unknown[];
}

export function buildRunTraceNodes(snapshot: RunTreeSnapshot, locale: string) {
  const { timestamp, failures } = snapshot.source;
  // The execution-wide tool error count cannot identify a failed call.
  const nodes = buildFaultPath({ timestamp, failures }, snapshot.interactions, locale);
  const rootInput = nodes.find(node => node.id === 'input:root');
  if (rootInput?.interactionIndex === undefined) return nodes;

  // The legacy tree can show the same captured interaction both above and inside the agent.
  return nodes.filter(node => {
    if (node === rootInput || node.kind !== 'user' || node.interactionIndex !== rootInput.interactionIndex) return true;
    if (node.faultRefs?.length) {
      rootInput.status = node.status;
      rootInput.faultRefs = [...new Set([...(rootInput.faultRefs ?? []), ...node.faultRefs])].sort((a, b) => a - b);
      rootInput.matchReason ??= node.matchReason;
      rootInput.tag ??= node.tag;
      rootInput.detail ??= node.detail;
    }
    return false;
  });
}

function indexNode<Key>(index: Map<Key, TraceNodeItem[]>, key: Key, node: TraceNodeItem) {
  const matches = index.get(key);
  if (matches) matches.push(node);
  else index.set(key, [node]);
}

export function createTraceTreeLookup(nodes: TraceNodeItem[], snapshot: RunTreeSnapshot) {
  const flattenedNodes = new Map<number, TraceNodeItem[]>();
  const calls = new Map<string, TraceNodeItem[]>();
  const interactions = new Map<number, TraceNodeItem[]>();
  const spans = new Map<string, TraceNodeItem[]>();
  for (const node of nodes) {
    if (node.interactionIndex !== undefined) indexNode(flattenedNodes, node.interactionIndex, node);
    if (node.toolCallId) indexNode(calls, node.toolCallId, node);
  }
  let position = 0;
  for (const [index, item] of snapshot.interactions.entries()) {
    for (const interaction of toRawTraceInteractions([item])) {
      const spanId = 'spanId' in interaction ? interaction.spanId : undefined;
      for (const node of flattenedNodes.get(position) ?? []) {
        indexNode(interactions, index, node);
        if (typeof spanId === 'string') indexNode(spans, spanId, node);
      }
      position++;
    }
  }
  return (event: TraceEvent, kind?: TraceNodeItem['kind']) => {
    const refs = event.meta?.source_refs?.filter(ref => (snapshot.sourceExecutionIds ?? [snapshot.executionId]).includes(ref.executionId)) ?? [];
    if (!refs.length) return;
    const matchesKind = (node: TraceNodeItem) => !kind || node.kind === kind || (kind === 'tool' && (node.kind === 'skill' || node.kind === 'task'));
    const callId = event.meta?.call_id;
    const direct = callId ? calls.get(callId)?.filter(matchesKind) : undefined;
    if (direct?.length === 1) return direct[0];
    const candidates = new Set(refs.flatMap(ref => {
      const native = ref.spanId ? spans.get(ref.spanId) : undefined;
      return native?.length ? native : ref.interactionIndex === undefined ? [] : interactions.get(ref.interactionIndex) ?? [];
    }));
    const matching = [...candidates].filter(node => matchesKind(node) && (!node.toolCallId || !callId || node.toolCallId === callId));
    return matching.length === 1 ? matching[0] : kind === 'user' ? matching.find(node => node.id === 'input:root') : undefined;
  };
}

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

'use client';

import { useMemo } from 'react';
import dagre from '@dagrejs/dagre';
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow,
  type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useI18n } from '@/i18n/provider';
import type { SkillFlow } from '@/lib/api/modules/optimization/skill-library';

type FlowStep = Extract<SkillFlow, { parsed: true }>['flow']['steps'][number];

type StepNodeData = {
  index: number;
  total: number;
  name: string;
  description?: string;
};

const NODE_WIDTH = 280;
const NODE_VPAD = 14;
const NODE_HPAD = 18;

const FLOW_FONT =
  '"Inter","PingFang SC","Microsoft YaHei","Source Han Sans CN",system-ui,-apple-system,sans-serif';

type NodeRole = 'start' | 'process' | 'end';

const NODE_PALETTE: Record<NodeRole, { bg: string; border: string; text: string; badge: string }> = {
  start:   { bg: 'var(--primary-subtle)', border: 'var(--primary)', text: 'var(--primary)', badge: 'var(--primary)' },
  process: { bg: 'var(--card)', border: 'var(--border)', text: 'var(--foreground)', badge: 'var(--foreground-muted)' },
  end:     { bg: 'var(--success-subtle)', border: 'var(--success)', text: 'var(--success)', badge: 'var(--success)' },
};

function roleOf(i: number, total: number): NodeRole {
  if (i === 0) return 'start';
  if (i === total - 1) return 'end';
  return 'process';
}

function estimateNodeHeight(data: StepNodeData): number {
  // Dagre positions nodes before React Flow measures their wrapped content.
  const approximateCharactersPerLine = 16;
  const nameLines = Math.max(1, Math.ceil((data.name?.length ?? 0) / approximateCharactersPerLine));
  const descLines = data.description
    ? Math.max(1, Math.ceil(data.description.length / approximateCharactersPerLine))
    : 0;
  return NODE_VPAD * 2 + nameLines * 22 + (descLines > 0 ? descLines * 18 + 4 : 0);
}

function StepNode({ data }: NodeProps<Node<StepNodeData>>) {
  const role = roleOf(data.index, data.total);
  const c = NODE_PALETTE[role];
  return (
    <div
      style={{
        width: NODE_WIDTH,
        display: 'flex',
        alignItems: 'flex-start',
        gap: 12,
        padding: `${NODE_VPAD}px ${NODE_HPAD}px`,
        borderRadius: 10,
        background: c.bg,
        border: `1.5px solid ${c.border}`,
        boxShadow: '0 1px 3px rgba(15, 23, 42, 0.05), 0 4px 12px rgba(15, 23, 42, 0.04)',
        boxSizing: 'border-box',
        fontFamily: FLOW_FONT,
      }}
    >
      <Handle type="target" position={Position.Top} style={{ opacity: 0, top: 0 }} />
      <div
        style={{
          flexShrink: 0,
          width: 24,
          height: 24,
          borderRadius: '50%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 12,
          fontWeight: 600,
          background: c.badge,
          color: 'var(--primary-foreground)',
          marginTop: 1,
          lineHeight: 1,
          letterSpacing: 0,
        }}
      >
        {data.index + 1}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: c.text,
            lineHeight: 1.5,
            wordBreak: 'break-word',
            overflowWrap: 'break-word',
          }}
        >
          {data.name}
        </div>
        {data.description && (
          <div
            style={{
              fontSize: 12,
              marginTop: 4,
              color: 'var(--foreground-muted)',
              lineHeight: 1.5,
              wordBreak: 'break-word',
              overflowWrap: 'break-word',
            }}
          >
            {data.description}
          </div>
        )}
      </div>
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0, bottom: 0 }} />
    </div>
  );
}

const NODE_TYPES = { step: StepNode };

function buildLayout(steps: FlowStep[]): { nodes: Node<StepNodeData>[]; edges: Edge[]; height: number } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', nodesep: 28, ranksep: 44, marginx: 16, marginy: 16 });

  const rawNodes: Node<StepNodeData>[] = steps.map((s, i) => {
    const data: StepNodeData = {
      index: i,
      total: steps.length,
      name: s.name,
      description: s.description,
    };
    const height = estimateNodeHeight(data);
    g.setNode(`s-${i}`, { width: NODE_WIDTH, height });
    return {
      id: `s-${i}`,
      type: 'step',
      position: { x: 0, y: 0 },
      data,
      draggable: false,
      selectable: false,
    };
  });

  const edges: Edge[] = [];
  for (let i = 0; i < steps.length - 1; i++) {
    g.setEdge(`s-${i}`, `s-${i + 1}`);
    edges.push({
      id: `e-${i}`,
      source: `s-${i}`,
      target: `s-${i + 1}`,
      type: 'smoothstep',
      style: { stroke: 'var(--foreground-muted)', strokeWidth: 2 },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 18,
        height: 18,
        color: 'var(--foreground-muted)',
      },
    });
  }

  dagre.layout(g);

  const nodes = rawNodes.map((n) => {
    const { x, y, width, height } = g.node(n.id);
    return {
      ...n,
      position: { x: x - width / 2, y: y - height / 2 },
    };
  });

  const { height: graphHeight } = g.graph();
  return { nodes, edges, height: graphHeight ?? 0 };
}

export function SkillExecutionFlow({ steps }: { steps: FlowStep[] }) {
  const { t } = useI18n();
  const { nodes, edges, height } = useMemo(() => buildLayout(steps), [steps]);
  const containerHeight = Math.min(Math.max(height + 48, 260), 640);

  return (
    <div
      role="region"
      aria-label={t('skills.executionFlow.title')}
      style={{
        height: containerHeight,
        borderRadius: 10,
        overflow: 'hidden',
        border: '1px solid var(--border)',
        background: 'var(--background-secondary)',
        fontFamily: FLOW_FONT,
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.15 }}
        minZoom={0.4}
        maxZoom={1.4}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={{
          'controls.ariaLabel': t('skills.executionFlow.controls'),
          'controls.zoomIn.ariaLabel': t('skills.executionFlow.zoomIn'),
          'controls.zoomOut.ariaLabel': t('skills.executionFlow.zoomOut'),
          'controls.fitView.ariaLabel': t('skills.executionFlow.fit'),
          'minimap.ariaLabel': t('skills.executionFlow.minimap'),
        }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag
        zoomOnScroll
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--border)" />
        <Controls showInteractive={false} />
        {steps.length > 6 && <MiniMap pannable zoomable style={{ height: 80, width: 120 }} />}
      </ReactFlow>
    </div>
  );
}

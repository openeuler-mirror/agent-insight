'use client';

import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/shared/ui/button';
import { cn } from '@/lib/shared/utils';
import type { CollaborationEvent, CollaborationNode } from '@/lib/api/modules/observation/collaborations';
import { useI18n } from '@/i18n/provider';

type Selection = { kind: 'node' | 'event'; id: string };
interface Point { x: number; y: number }

const MAX_NODES = 200;
const NODE_WIDTH = 190;
const NODE_HEIGHT = 60;

function buildGraph(nodes: CollaborationNode[], events: CollaborationEvent[]) {
  const visible = nodes.slice(0, MAX_NODES);
  const radius = Math.max(230, visible.length * 35);
  const size = radius * 2 + 260;
  const center = size / 2;
  const positions = new Map(visible.map((node, index) => {
    const angle = index * 2 * Math.PI / visible.length - Math.PI / 2;
    return [node.sessionId, visible.length === 1 ? { x: center, y: center } : {
      x: center + radius * Math.cos(angle), y: center + radius * Math.sin(angle),
    }];
  }));
  const counts = new Map<string, number>();
  const edges = events.flatMap(item => {
    const from = positions.get(item.fromSessionId);
    const to = positions.get(item.toSessionId);
    if (!from || !to) return [];
    const key = JSON.stringify([item.fromSessionId, item.toSessionId]);
    const ordinal = counts.get(key) ?? 0;
    counts.set(key, ordinal + 1);
    if (item.fromSessionId === item.toSessionId) {
      const top = from.y - NODE_HEIGHT / 2;
      const height = 52 + ordinal * 18;
      return [{
        item, label: { x: from.x, y: top - height * 0.75 },
        path: `M ${from.x - 20} ${top} C ${from.x - 70} ${top - height}, ${from.x + 70} ${top - height}, ${from.x + 20} ${top - 3}`,
      }];
    }
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const offset = 38 + ordinal * 22;
    const control = {
      x: (from.x + to.x) / 2 - (to.y - from.y) / length * offset,
      y: (from.y + to.y) / 2 + (to.x - from.x) / length * offset,
    };
    const inset = (point: Point) => {
      const dx = control.x - point.x;
      const dy = control.y - point.y;
      const scale = Math.min((NODE_WIDTH / 2 + 3) / Math.abs(dx), (NODE_HEIGHT / 2 + 3) / Math.abs(dy));
      return { x: point.x + dx * scale, y: point.y + dy * scale };
    };
    const start = inset(from);
    const end = inset(to);
    return [{
      item,
      label: { x: (start.x + end.x) / 4 + control.x / 2, y: (start.y + end.y) / 4 + control.y / 2 },
      path: `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`,
    }];
  });
  return { visible, size, positions, edges };
}

function keyActivation(event: KeyboardEvent, activate: () => void) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    activate();
  }
}

function truncate(label: string, max: number) {
  return label.length > max ? label.slice(0, max - 1) + '…' : label;
}

export function CollaborationGraph({ nodes, events, selection, onSelect }: {
  nodes: CollaborationNode[];
  events: CollaborationEvent[];
  selection?: Selection;
  onSelect(value: Selection): void;
}) {
  const { t: translate } = useI18n();
  const [zoom, setZoom] = useState(1);
  const arrow = useId();
  const { visible, size, positions, edges } = useMemo(() => buildGraph(nodes, events), [nodes, events]);
  if (!nodes.length) return <p className="text-sm text-foreground-muted">{translate('observation.collaboration-graph.no-session-nodes-to-display')}</p>;
  return (
    <section aria-label={translate('observation.collaboration-graph.collaboration-graph')} className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button variant="outline" size="sm" disabled={zoom <= 0.1} onClick={() => setZoom(Math.max(0.1, zoom / 1.4))}>{translate('observation.collaboration-graph.zoom-out')}</Button>
        <span>{Math.round(zoom * 100)}%</span>
        <Button variant="outline" size="sm" disabled={zoom >= 2} onClick={() => setZoom(Math.min(2, zoom * 1.4))}>{translate('observation.collaboration-graph.zoom-in')}</Button>
        <Button variant="ghost" size="sm" onClick={() => setZoom(1)}>{translate('observation.collaboration-graph.reset')}</Button>
        {nodes.length > MAX_NODES && <span className="text-foreground-muted">{translate('observation.collaboration-graph.showing-the-first')}{" "}{MAX_NODES}{" "}{translate('observation.collaboration-graph.nodes-see-the-event-list-for-other-relationships')}</span>}
      </div>
      <div className="max-h-[640px] overflow-auto rounded-md border border-[var(--card-border)] bg-card">
        <svg width={size * zoom} height={size * zoom} viewBox={`0 0 ${size} ${size}`} className="text-foreground">
          <defs><marker id={arrow} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,0 L8,4 L0,8 Z" fill="currentColor" />
          </marker></defs>
          {edges.map(({ item, label, path }) => {
            const chosen = selection?.kind === 'event' && selection.id === item.eventId;
            const activate = () => onSelect({ kind: 'event', id: item.eventId });
            return <g key={item.eventId} role="button" tabIndex={0} aria-pressed={chosen}
              aria-label={`${item.fromSessionId} → ${item.toSessionId} · ${item.description}`}
              onClick={activate} onKeyDown={event => keyActivation(event, activate)}
              className={cn('cursor-pointer', chosen ? 'text-primary' : 'text-foreground-muted')}>
              <path d={path} fill="none" stroke="transparent" strokeWidth={18} />
              <path d={path} fill="none" stroke="currentColor" strokeWidth={2}
                strokeDasharray={item.fromAnchor.status === 'confirmed' ? undefined : '5 4'} markerEnd={`url(#${arrow})`} />
              <text x={label.x} y={label.y} textAnchor="middle" fontSize={12} fill="currentColor" stroke="var(--card-bg)"
                strokeWidth={4} paintOrder="stroke">{truncate(item.description, 22)}</text>
            </g>;
          })}
          {visible.map(node => {
            const point = positions.get(node.sessionId);
            if (!point) return null;
            const chosen = selection?.kind === 'node' && selection.id === node.sessionId;
            const activate = () => onSelect({ kind: 'node', id: node.sessionId });
            return <g key={node.sessionId} role="button" tabIndex={0} aria-pressed={chosen} aria-label={translate('observation.collaboration-graph.session', { name: String(node.name) })}
              onClick={activate} onKeyDown={event => keyActivation(event, activate)} className="cursor-pointer">
              <rect x={point.x - NODE_WIDTH / 2} y={point.y - NODE_HEIGHT / 2} width={NODE_WIDTH} height={NODE_HEIGHT} rx={8}
                fill="var(--background)" stroke={chosen ? 'var(--primary)' : 'var(--border)'} strokeWidth={2} />
              <text x={point.x} y={point.y - 1} textAnchor="middle" fill="currentColor" fontSize={14}>{truncate(node.name, 22)}</text>
              <text x={point.x} y={point.y + 15} textAnchor="middle" fill="currentColor" fontSize={11}>
                {node.traceResolution === 'resolved' ? translate('observation.collaboration-graph.linked-trace') : translate('observation.collaboration-graph.waiting-for-a-linked-trace')}
              </text>
            </g>;
          })}
        </svg>
      </div>
    </section>
  );
}

'use client';

import { useId, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { FleetBreakdowns } from '@/lib/api/modules/observation/fleet-drilldown';

type Network = FleetBreakdowns['orchestration']['collab'];

export function FleetCollaborationNetwork({ data, onAgent }: { data: Network; onAgent(name: string): void }) {
  const { t, localeTag } = useI18n();
  const [zoom, setZoom] = useState(1);
  const [focused, setFocused] = useState<string>();
  const [dragged, setDragged] = useState<Record<string, { x: number; y: number }>>({});
  const gesture = useRef<{ id: string; x: number; y: number; left: number; top: number; moved: boolean }>(null);
  const marker = useId();
  const width = Math.max(420, data.nodes.length * 24);
  const center = width / 2;
  const count = (value: number) => value.toLocaleString(localeTag);
  const nodes = new Map(data.nodes.map((node, index) => {
    const angle = index * 2 * Math.PI / data.nodes.length - Math.PI / 2;
    const radius = data.nodes.length === 1 ? 0 : center - 72;
    return [node.id, {
      ...node, radius: Math.min(20, 9 + Math.sqrt(node.degree) * 3),
      ...(Object.hasOwn(dragged, node.id) ? dragged[node.id] : {
        x: center + radius * Math.cos(angle), y: center + radius * Math.sin(angle),
      }),
    }];
  }));
  return <section className="space-y-2" aria-label={t('observation.fleet-network.title')}>
    <h2 className="font-medium">{t('observation.fleet-network.title')}</h2>
    {!nodes.size ? <p className="text-sm text-foreground-muted">{t('observation.fleet-network.no-relationships')}</p> : <>
      <div className="flex items-center gap-2 text-sm">
        <Button type="button" variant="outline" size="sm" disabled={zoom <= .6}
          onClick={() => setZoom(value => Math.max(.6, value / 1.25))}>{t('observation.collaboration-graph.zoom-out')}</Button>
        <span>{count(Math.round(zoom * 100))}%</span>
        <Button type="button" variant="outline" size="sm" disabled={zoom >= 2}
          onClick={() => setZoom(value => Math.min(2, value * 1.25))}>{t('observation.collaboration-graph.zoom-in')}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => { setZoom(1); setDragged({}); }}>{t('observation.collaboration-graph.reset')}</Button>
      </div>
      <div className="max-h-[450px] overflow-auto rounded-md border border-border bg-background-secondary">
        <svg width={width * zoom} height={width * zoom} viewBox={`0 0 ${width} ${width}`}>
          <defs><marker id={marker} markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill="var(--foreground-muted)" />
          </marker></defs>
          {data.edges.map(edge => {
            const start = nodes.get(edge.from);
            const end = nodes.get(edge.to);
            if (!start || !end) return null;
            const dx = end.x - start.x;
            const dy = end.y - start.y;
            const length = Math.hypot(dx, dy) || 1;
            const offset = Math.min(length / 2, end.radius + 2);
            return <line key={JSON.stringify([edge.from, edge.to])} x1={start.x} y1={start.y}
              x2={end.x - dx / length * offset} y2={end.y - dy / length * offset}
              markerEnd={`url(#${marker})`} stroke="var(--foreground-muted)" strokeWidth={Math.min(5, 1.5 + edge.weight / 2)}
              opacity={!focused || [edge.from, edge.to].includes(focused) ? .85 : .25}>
              <title>{edge.from} → {edge.to} · {count(edge.weight)}</title>
            </line>;
          })}
          {[...nodes.values()].map(node => (
            <g key={node.id} role="button" tabIndex={0} aria-label={t('observation.fleet-network.agent-details', { agent: node.id, degree: count(node.degree) })}
              className="cursor-pointer touch-none select-none" onClick={() => {
                if (!gesture.current?.moved) onAgent(node.id);
                gesture.current = null;
              }}
              onPointerDown={event => {
                if (event.button !== 0) return;
                gesture.current = { id: node.id, x: event.clientX, y: event.clientY, left: node.x, top: node.y, moved: false };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={event => {
                const active = gesture.current;
                if (active?.id !== node.id || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const dx = event.clientX - active.x;
                const dy = event.clientY - active.y;
                if (Math.hypot(dx, dy) < 6 && !active.moved) return;
                active.moved = true;
                const limit = (value: number) => Math.max(32, Math.min(width - 32, value));
                setDragged(current => ({ ...current, [node.id]: { x: limit(active.left + dx / zoom), y: limit(active.top + dy / zoom) } }));
              }}
              onPointerCancel={() => { gesture.current = null; }}
              onFocus={() => setFocused(node.id)} onBlur={() => setFocused(undefined)}
              onPointerEnter={() => setFocused(node.id)} onPointerLeave={() => setFocused(undefined)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onAgent(node.id); }
              }}>
              <circle cx={node.x} cy={node.y} r={node.radius} fill="var(--primary-subtle)" stroke="var(--primary)" strokeWidth={2} />
              <text x={node.x} y={node.y + node.radius + 14} textAnchor="middle" fontSize={12} fill="var(--foreground)">{node.id}</text>
              <title>{node.id} · {count(node.degree)}</title>
            </g>
          ))}
        </svg>
      </div>
    </>}
  </section>;
}

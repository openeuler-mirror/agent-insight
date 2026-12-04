'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';

const layoutKey = 'playground:layout:v1';
const panels = {
  chatPanelWidth: { property: '--pg-chat-w', initial: 480, min: 280, max: 800 },
  fileTreeWidth: { property: '--pg-tree-w', initial: 240, min: 160, max: 480 },
  chatInputHeight: { property: '--pg-chat-input-h', initial: 80, min: 60, max: 400 },
};

export function SkillGeneratorResizeHandle({ workspace, panel, label }: {
  workspace: RefObject<HTMLDivElement | null>;
  panel: keyof typeof panels;
  label: string;
}) {
  const { property, initial, min, max } = panels[panel];
  const vertical = panel === 'chatInputHeight';
  const [size, setSize] = useState(initial);
  const drag = useRef<{ coordinate: number; size: number; latest: number }>(undefined);
  const clamp = (value: number) => Math.round(Math.max(min, Math.min(max, value)));

  useEffect(() => {
    let value = initial;
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(layoutKey) ?? '{}')?.[panel];
      if (typeof saved === 'number' && Number.isFinite(saved)) {
        value = Math.round(Math.max(min, Math.min(max, saved)));
      }
    } catch {}
    setSize(value);
    workspace.current?.style.setProperty(property, value + 'px');
  }, [workspace, panel, property, initial, min, max]);

  function commit(value: number) {
    setSize(value);
    workspace.current?.style.setProperty(property, value + 'px');
    try {
      const saved = JSON.parse(localStorage.getItem(layoutKey) ?? '{}');
      localStorage.setItem(layoutKey, JSON.stringify({ ...saved, [panel]: value }));
    } catch {
      try { localStorage.setItem(layoutKey, JSON.stringify({ [panel]: value })); } catch {}
    }
  }

  return <div role="separator" tabIndex={0} className={'generator-resize-handle ' + (vertical ? 'generator-resize-height' : 'generator-resize-width')}
    aria-label={label} aria-orientation={vertical ? 'horizontal' : 'vertical'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={size}
    onKeyDown={event => {
      const increase = vertical ? 'ArrowUp' : 'ArrowRight';
      const decrease = vertical ? 'ArrowDown' : 'ArrowLeft';
      if (event.key !== increase && event.key !== decrease) return;
      event.preventDefault();
      commit(clamp(size + (event.key === increase ? 24 : -24)));
    }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { coordinate: vertical ? event.clientY : event.clientX, size, latest: size };
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const delta = vertical ? start.coordinate - event.clientY : event.clientX - start.coordinate;
      start.latest = clamp(start.size + delta);
      workspace.current?.style.setProperty(property, start.latest + 'px');
    }}
    onLostPointerCapture={() => {
      const value = drag.current?.latest;
      drag.current = undefined;
      if (value !== undefined) commit(value);
    }} />;
}

'use client';

import { GripVertical } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { useI18n } from '@/i18n/provider';

const minimum = 320;
const preference = 'skill-workbench-copilot-width';

export function CopilotLayout({ header, conversation, workspace }: {
  header: ReactNode;
  conversation: ReactNode;
  workspace: ReactNode;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: number; width: number }>(null);
  const [width, setWidth] = useState(420);
  const [availableWidth, setAvailableWidth] = useState(0);
  const maximum = Math.max(minimum, availableWidth - 368);
  const displayedWidth = Math.min(width, maximum);
  const label = t('skillWorkbench.copilot.resize');

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => setAvailableWidth(entries[0].contentRect.width));
    observer.observe(element);
    try {
      const saved = Number(localStorage.getItem(preference));
      if (Number.isFinite(saved) && saved >= minimum) setWidth(saved);
    } catch {}
    return () => observer.disconnect();
  }, []);

  function resize(value: number) {
    setWidth(Math.round(Math.min(maximum, Math.max(minimum, value))));
  }

  function save() {
    try { localStorage.setItem(preference, String(displayedWidth)); } catch {}
  }

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background lg:flex-row">
      <aside className="relative flex min-h-64 shrink-0 flex-col border-b border-border bg-card lg:h-full lg:w-[var(--copilot-width)] lg:border-b-0"
        style={{ '--copilot-width': displayedWidth + 'px' } as CSSProperties}>
        {header}
        <div className="relative flex min-h-0 flex-1 flex-col lg:overflow-auto">{conversation}</div>
      </aside>
      <div role="separator" aria-label={label} title={label} aria-orientation="vertical" aria-valuemin={minimum}
        aria-valuemax={Math.round(maximum)} aria-valuenow={displayedWidth} tabIndex={0}
        className="group relative z-10 hidden w-2 shrink-0 touch-none cursor-col-resize bg-background outline-none lg:block"
        onPointerDown={event => {
          event.preventDefault();
          drag.current = { start: event.clientX, width: displayedWidth };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (drag.current) resize(drag.current.width + event.clientX - drag.current.start);
        }}
        onLostPointerCapture={() => { if (drag.current) save(); drag.current = null; }}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const next = Math.round(Math.min(maximum, Math.max(minimum, displayedWidth + (event.key === 'ArrowLeft' ? -24 : 24))));
          setWidth(next);
          try { localStorage.setItem(preference, String(next)); } catch {}
        }}>
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border group-hover:bg-primary group-focus:bg-primary" />
        <span className="absolute top-1/2 left-1/2 flex h-9 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card text-foreground-muted shadow-sm group-hover:text-primary group-focus:text-primary">
          <GripVertical className="size-3" />
        </span>
      </div>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col lg:overflow-auto">{workspace}</section>
    </div>
  );
}

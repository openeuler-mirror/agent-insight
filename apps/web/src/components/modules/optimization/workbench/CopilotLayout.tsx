'use client';

import { GripVertical } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { useI18n } from '@/i18n/provider';

const minimum = 320;
const defaultWidth = 410;
const workspaceMinimum = 640;
const dividerWidth = 8;
const preference = 'skill-workbench-copilot-width';

export function CopilotLayout({ header, history, conversation, workspace, scrollConversation = true, workspaceFocused = false }: {
  header: ReactNode;
  history?: ReactNode;
  conversation: ReactNode;
  workspace: ReactNode;
  scrollConversation?: boolean;
  workspaceFocused?: boolean;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: number; width: number }>(null);
  const [width, setWidth] = useState(defaultWidth);
  const [availableWidth, setAvailableWidth] = useState(defaultWidth + workspaceMinimum + dividerWidth);
  const maximum = Math.max(minimum, availableWidth - workspaceMinimum - dividerWidth);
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
    <div ref={root} className="flex min-h-0 flex-1 overflow-hidden bg-background">
      <aside className={`relative min-h-0 w-[var(--copilot-width)] shrink-0 flex-col bg-card ${workspaceFocused ? 'hidden lg:flex' : 'flex'}`}
        style={{ '--copilot-width': displayedWidth + 'px' } as CSSProperties}>
        {header}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {history}
          <div className={`flex min-h-0 flex-1 flex-col ${scrollConversation ? 'overflow-auto' : 'overflow-hidden'}`}>{conversation}</div>
        </div>
      </aside>
      <div role="separator" aria-label={label} title={label} aria-orientation="vertical" aria-valuemin={minimum}
        aria-valuemax={Math.round(maximum)} aria-valuenow={displayedWidth} tabIndex={0}
        className={`group relative z-10 w-2 shrink-0 touch-none cursor-col-resize bg-background outline-none ${workspaceFocused ? 'hidden lg:block' : ''}`}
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
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">{workspace}</section>
    </div>
  );
}

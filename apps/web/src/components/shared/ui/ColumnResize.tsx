'use client';

import { useRef } from 'react';

export function ColumnResize({ label, width, min, max, onResize }: {
  label: string; width: number; min: number; max: number; onResize(value: number, tableWidth?: number): void;
}) {
  const drag = useRef<{ x: number; width: number; tableWidth?: number }>(undefined);
  function resize(start: { width: number; tableWidth?: number }, delta: number) {
    const next = Math.max(min, Math.min(max, Math.round(start.width + delta)));
    onResize(next, start.tableWidth === undefined ? undefined : start.tableWidth + next - start.width);
  }
  return <span role="separator" aria-orientation="vertical" aria-label={label} aria-valuemin={min} aria-valuemax={max}
    aria-valuenow={width} tabIndex={0}
    className="absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize touch-none border-r-2 border-transparent hover:border-primary focus-visible:border-primary"
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      drag.current = {
        x: event.clientX, width: event.currentTarget.parentElement?.offsetWidth ?? width,
        tableWidth: event.currentTarget.closest('table')?.offsetWidth,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => { if (drag.current) resize(drag.current, event.clientX - drag.current.x); }}
    onLostPointerCapture={() => { drag.current = undefined; }}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      resize({
        width: event.currentTarget.parentElement?.offsetWidth ?? width,
        tableWidth: event.currentTarget.closest('table')?.offsetWidth,
      }, event.key === 'ArrowRight' ? 16 : -16);
    }} />;
}

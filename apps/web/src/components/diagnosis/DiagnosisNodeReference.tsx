'use client';

import { AtSign, X } from 'lucide-react';
import type { FaultTraceNode } from '@/lib/api/fault-trace';

export function DiagnosisNodeReference({ label, kind, locate, remove, removeLabel, disabled }: {
  label: string;
  kind?: FaultTraceNode['kind'];
  locate?: () => void;
  remove?: () => void;
  removeLabel?: string;
  disabled?: boolean;
}) {
  return <span className="inline-flex min-w-0 max-w-full items-center gap-[5px] rounded-md border border-primary-border bg-card py-0.5 pr-1.5 pl-[3px] align-middle text-[11.5px] leading-[1.3] font-medium">
    <button type="button" className="inline-flex min-w-0 items-center gap-[5px] text-left hover:text-primary"
      aria-label={label} disabled={!locate} onClick={locate}>
      <span className="grid size-4 shrink-0 place-items-center rounded-sm bg-primary text-primary-foreground" aria-hidden="true"><AtSign size={9} /></span>
      {kind && <span className="shrink-0 border-r border-primary-border pr-[5px] font-mono text-[9px] leading-none font-bold text-foreground-muted" aria-hidden="true">
        {kind === 'system' ? 'SYS' : kind.toUpperCase()}
      </span>}
      <span className="max-w-[180px] truncate">{label}</span>
    </button>
    {remove && <button type="button" className="shrink-0 text-foreground-muted" disabled={disabled} aria-label={removeLabel}
      onClick={remove}><X size={10} aria-hidden="true" /></button>}
  </span>;
}

'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { DiagnosisRun } from '@/lib/api/modules/diagnosis/diagnosis';
import { findingLimit } from '@/lib/modules/diagnosis/team-optimization';

type Finding = NonNullable<DiagnosisRun['findings']>[number] & { index: number };

export function FindingMultiSelect({ skillLabel, findings, eligible, selected, disabled, onChange, emptyReason }: {
  skillLabel?: string;
  findings: Finding[];
  eligible: ReadonlySet<number>;
  selected: number[];
  emptyReason?: string;
  disabled: boolean;
  onChange(values: number[]): void;
}) {
  const { t, localeTag } = useI18n();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const button = trigger.current;
    const popup = panel.current;
    if (!open || !button || !popup) return;
    function position(anchor: HTMLButtonElement, content: HTMLDivElement) {
      const { clientWidth, clientHeight } = document.documentElement;
      const { left, top, bottom, width } = anchor.getBoundingClientRect();
      const edge = 8;
      const gap = 6;
      const below = Math.max(0, clientHeight - bottom - gap - edge);
      const above = Math.max(0, top - gap - edge);
      const opensAbove = content.scrollHeight > below && above > below;
      const panelWidth = Math.min(Math.max(320, width), clientWidth - edge * 2);
      Object.assign(content.style, {
        width: panelWidth + 'px',
        left: Math.max(edge, Math.min(left, clientWidth - panelWidth - edge)) + 'px',
        top: opensAbove ? 'auto' : Math.max(edge, bottom + gap) + 'px',
        bottom: opensAbove ? Math.max(edge, clientHeight - top + gap) + 'px' : 'auto',
        maxHeight: (opensAbove ? above : below) + 'px',
      });
    }
    const reposition = () => position(button, popup);
    reposition();
    popup.focus({ preventScroll: true });
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open]);

  const bulk = [...eligible].slice(0, findingLimit);
  const clear = selected.length > 0 && selected.length === bulk.length;
  const preview = findings.filter(finding => selected.includes(finding.index)).map(finding => skillLabel ? finding.explanation.split('\n')[0] : finding.explanation)
    .join(localeTag.startsWith('zh') ? '；' : '; ');
  const key = 'diagnosis.runParity.';

  // Keep the absolutely positioned screen-reader label inside the scrolling report.
  return <div className="relative">
    <div className={skillLabel ? "sr-only" : "mb-2 flex items-center justify-between gap-3"}>
      <p id={id + '-label'} className="text-xs font-medium">{t(key + 'diagnosticFindings')} {skillLabel}</p>
      {!skillLabel && <span className="text-xs text-foreground-muted">{t(key + 'usedInOptimization')}</span>}
    </div>
    <button type="button" ref={trigger} popoverTarget={id} aria-haspopup="dialog" aria-expanded={open}
      aria-labelledby={skillLabel ? id + '-label ' + id + '-value' : undefined} aria-controls={id} disabled={disabled || !findings.length} onClick={event => event.currentTarget.focus({ preventScroll: true })}
      className="flex min-h-14 w-full items-center gap-3 rounded-md border border-border bg-card px-3 py-2 text-left outline-none transition-colors hover:border-primary focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60">
      <span id={id + '-value'} className="min-w-0 flex-1">
        <span className="block text-xs font-medium">{selected.length
          ? t(key + 'selectedFindings', { count: selected.length }) : t(key + 'selectFindings')}</span>
        <span className={skillLabel && preview ? "mt-1 line-clamp-2 break-words text-xs" : "mt-1 block truncate text-xs text-foreground-muted"}>{preview || (findings.length
          ? t(skillLabel ? 'team.availableFindings' : key + 'availableFindings', { count: eligible.size }) : emptyReason || t(key + 'noOptimizationFindings'))}</span>
      </span>
      <span className="rounded-full bg-primary-subtle px-2 py-0.5 text-xs font-medium text-primary">{selected.length}</span>
      <ChevronDown className="size-4 shrink-0 text-foreground-muted" aria-hidden />
    </button>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-labelledby={id + '-label'} tabIndex={-1}
      onToggle={event => setOpen(event.newState === 'open')}
      className="fixed inset-auto m-0 overflow-y-auto overscroll-contain rounded-md border border-card-border bg-card text-card-foreground shadow-sm outline-none">
      <div className="flex items-center justify-between gap-3 border-b border-border bg-background-secondary px-3 py-2">
        <span className="text-xs text-foreground-secondary">{t(key + 'chooseFindings')}</span>
        <button type="button" disabled={disabled || !bulk.length} onClick={() => onChange(clear ? [] : bulk)}
          className="shrink-0 text-xs font-medium text-primary disabled:opacity-50">
          {clear ? t(key + 'clearFindings') : eligible.size > findingLimit
            ? t(key + 'selectFirstFindings', { count: findingLimit }) : t(key + 'selectAllFindings')}
        </button>
      </div>
      <fieldset disabled={disabled} className="max-h-80 overflow-y-auto overscroll-contain">
        {findings.map(finding => {
          const checked = selected.includes(finding.index);
          const reason = !finding.skill?.digest ? t(key + 'findingHasNoBaseline')
            : !eligible.has(finding.index) ? t(key + 'findingRequiresBaseline') : undefined;
          return <label key={finding.index} className="flex items-start gap-2.5 border-b border-border px-3 py-3 last:border-b-0 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 hover:bg-background-secondary">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={checked}
              disabled={!!reason || (!checked && selected.length >= findingLimit)}
              onChange={event => onChange(event.target.checked ? [...selected, finding.index] : selected.filter(index => index !== finding.index))} />
            <span className="min-w-0 flex-1">
              <strong className="block break-words text-xs font-medium leading-5 text-foreground">{finding.explanation}</strong>
              {reason && <small className="block text-[11px] text-foreground-muted">{reason}</small>}
            </span>
          </label>;
        })}
      </fieldset>
      <div className="flex items-center justify-between border-t border-border bg-background-secondary px-3 py-2 text-xs text-foreground-muted">
        <span>{t(key + 'findingCount', { count: selected.length, total: findings.length })}</span>
        {skillLabel ? <button type="button" className="font-medium text-primary" onClick={() => panel.current?.hidePopover()}>
          {t('team.done')}
        </button> : <span>{t(key + 'multipleFindings')}</span>}
      </div>
    </div>
  </div>;
}

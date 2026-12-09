'use client';

import { useId, useState } from 'react';
import { ChevronDown, CircleHelp } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { ReliabilityCatalog } from '@/lib/api/benchmark';
import {
  RELIABILITY_SUBTYPE_EXAMPLES,
  reliabilityClassConditions,
  reliabilityClassDescription,
  reliabilityClassLabel,
  reliabilityConditionLabel,
  reliabilitySubtypeDescription,
} from '@/lib/harbor-reliability';

const unescapeNewlines = (text: string) => text.replace(/\\n/g, '\n');

function SubtypeExample({ name, hook }: { name: string; hook?: string }) {
  const { t } = useI18n();
  const example = RELIABILITY_SUBTYPE_EXAMPLES[name];
  if (!example) return null;
  const effectiveHook = hook ?? example.hook;
  const textClass = 'block whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[11px] leading-snug line-clamp-3';
  const captionClass = 'block text-[10.5px] font-medium text-foreground-muted';
  const label = reliabilityConditionLabel(name, undefined, t);
  const afterText = example.emptyOutput ? t('evaluation.reliability.emptyOutput') : unescapeNewlines(example.after);
  const amberStyle: React.CSSProperties = {
    borderLeft: '2px solid color-mix(in srgb, var(--warning) 45%, var(--border))',
    background: 'color-mix(in srgb, var(--warning) 5%, var(--background))',
  };

  if (effectiveHook === 'tool.before' || example.before === undefined) {
    return (
      <span className="mt-2 block" aria-label={t('evaluation.reliability.subtypeExampleAria', { name: label })}>
        <span className="block rounded-md border border-border px-2.5 py-1.5" style={amberStyle}>
          <span className={captionClass}>{t('evaluation.reliability.toolNotExecutedAgentSaw')}</span>
          <span className={textClass} title={afterText}>{afterText}</span>
        </span>
      </span>
    );
  }

  const beforeText = unescapeNewlines(example.before);
  return (
    <span className="mt-2 block" aria-label={t('evaluation.reliability.subtypeExampleAria', { name: label })}>
      <span className="block rounded-md border border-border bg-background-secondary px-2.5 py-1.5"
        style={{ borderLeft: '2px solid var(--border-dark)' }}>
        <span className={captionClass}>{t('evaluation.reliability.toolReturned')}</span>
        <span className={textClass} title={beforeText}>{beforeText}</span>
      </span>
      <span aria-hidden="true" className="block py-0.5 text-center text-[11px] leading-none text-foreground-muted">↓</span>
      <span className="block rounded-md border border-border px-2.5 py-1.5" style={amberStyle}>
        <span className={captionClass}>{t('evaluation.reliability.agentSaw')}</span>
        <span className={textClass} title={afterText}>{afterText}</span>
      </span>
    </span>
  );
}

/**
 * Harbor reliability perturbation class and subtype selector for Step 1 of experiment creation.
 */
export function ReliabilityClassPicker({ catalog, error, selected, onChange, selectedSubtypes, onSubtypesChange }: {
  catalog: ReliabilityCatalog | null;
  error: string;
  selected: string[];
  onChange: (next: string[]) => void;
  selectedSubtypes: Record<string, string[]>;
  onSubtypesChange: (key: string, next: string[]) => void;
}) {
  const { t } = useI18n();
  const [openClass, setOpenClass] = useState<string | null>(null);
  const [explainOpen, setExplainOpen] = useState(false);
  const explainId = useId();
  const box = 'mt-3 grid gap-3 rounded-lg border border-border bg-background-secondary p-3 text-xs';

  if (error) return <div role="alert" className={`${box} text-error`}>{error}</div>;
  if (!catalog) return <div role="status" className={box}>{t('evaluation.reliability.loadingCatalog')}</div>;

  return (
    <div className={box} aria-label={t('evaluation.reliability.perturbationTypes')}>
      <div className="flex items-center gap-1.5">
        <span className="text-sm font-semibold">{t('evaluation.reliability.perturbationTypes')}</span>
        <span className="relative inline-flex"
          onMouseEnter={() => setExplainOpen(true)}
          onMouseLeave={() => setExplainOpen(false)}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setExplainOpen(false); }}>
          <button
            type="button"
            aria-label={t('evaluation.reliability.whatIsPerturbation')}
            aria-describedby={explainOpen ? explainId : undefined}
            aria-expanded={explainOpen}
            onClick={() => setExplainOpen(value => !value)}
            onFocus={() => setExplainOpen(true)}
            onKeyDown={event => { if (event.key === 'Escape') setExplainOpen(false); }}
            className="inline-flex size-5 cursor-help items-center justify-center rounded-full text-foreground-muted hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
          >
            <CircleHelp className="size-4" aria-hidden />
          </button>
          {explainOpen && (
            <div role="tooltip" id={explainId}
              className="absolute left-0 top-full z-40 mt-1.5 w-[min(22rem,calc(100vw-2rem))] whitespace-normal rounded-md border border-border bg-card p-3 text-left text-xs leading-relaxed text-foreground shadow-md">
              {t('evaluation.reliability.perturbationExplain')}
            </div>
          )}
        </span>
      </div>
      {catalog.classes.map(item => {
        const label = reliabilityClassLabel(item.key, t, item.label);
        const description = reliabilityClassDescription(item.key, t);
        const checked = selected.includes(item.key);
        const last = checked && selected.length === 1;
        const subtypes = selectedSubtypes[item.key] ?? item.defaults;
        const options = reliabilityClassConditions(catalog.conditions, item);
        const expanded = checked && openClass === item.key;
        return (
          <div key={item.key} className={`rounded-lg border bg-card transition-colors ${checked ? 'border-primary-border' : 'border-border'}`}>
            <div className="flex flex-wrap items-start gap-3 p-3">
              <label className="flex min-w-0 flex-1 items-start gap-2.5" style={{ cursor: last ? 'not-allowed' : 'pointer' }}>
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-[var(--primary)]"
                  checked={checked}
                  disabled={last}
                  title={last ? t('evaluation.reliability.keepAtLeastOneClass') : undefined}
                  onChange={() => onChange(checked
                    ? selected.filter(key => key !== item.key)
                    : catalog.classes.map(entry => entry.key).filter(key => key === item.key || selected.includes(key)))}
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{label}</span>
                  {description && <span className="mt-0.5 block text-foreground-muted">{description}</span>}
                </span>
              </label>
              <button
                type="button"
                disabled={!checked}
                aria-label={t('evaluation.reliability.subtypesAria', { label })}
                aria-expanded={expanded}
                onClick={() => setOpenClass(expanded ? null : item.key)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-background-secondary disabled:cursor-not-allowed disabled:opacity-50"
              >
                {checked
                  ? t('evaluation.reliability.subtypesSelectedCount', { selected: subtypes.length, total: options.length })
                  : t('evaluation.reliability.subtypesLabel')}
                <ChevronDown aria-hidden="true" className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
              </button>
              {checked && !expanded && (
                <div className="flex w-full flex-wrap gap-1.5 pl-[26px]">
                  {subtypes.map(name => (
                    <span key={name} className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-foreground-secondary">
                      {reliabilityConditionLabel(name, undefined, t)}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {expanded && (
              <div className="border-t border-border p-3" aria-label={t('evaluation.reliability.subtypesListAria', { label })}>
                <p className="mb-2 text-foreground-muted">{t('evaluation.reliability.subtypeRuleHint')}</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {options.map(name => {
                    const chosen = subtypes.includes(name);
                    const only = chosen && subtypes.length === 1;
                    const condition = catalog.conditions.find(entry => entry.name === name);
                    const subDescription = reliabilitySubtypeDescription(name, t, condition?.summary);
                    return (
                      <label
                        key={name}
                        className={`flex items-start gap-2 rounded-md border p-2.5 transition-colors ${chosen
                          ? 'border-primary-border bg-primary-subtle'
                          : 'border-border bg-background hover:bg-background-secondary'}`}
                        style={{ cursor: only ? 'not-allowed' : 'pointer' }}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 size-3.5 accent-[var(--primary)]"
                          checked={chosen}
                          disabled={only}
                          title={only ? t('evaluation.reliability.keepAtLeastOneSubtype') : undefined}
                          onChange={() => onSubtypesChange(item.key, chosen ? subtypes.filter(value => value !== name) : [...subtypes, name])}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] font-medium">{reliabilityConditionLabel(name, undefined, t)}</span>
                          {subDescription && (
                            <span className="mt-0.5 block leading-relaxed text-foreground-muted">{subDescription}</span>
                          )}
                          <SubtypeExample name={name} hook={condition?.hook} />
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

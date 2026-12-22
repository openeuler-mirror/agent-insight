'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Globe, Settings2 } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { ModelSummary } from '@/lib/api/modules/foundation/model-config/model-config';
import type { GeneratorSettings } from '@/lib/api/modules/optimization/skill-workflows';

const collapseWidth = 424;

export function SkillGeneratorControls({ models, settings, busy, searchAvailable, onChange }: {
  models: readonly ModelSummary[];
  settings: GeneratorSettings;
  busy: boolean;
  searchAvailable: boolean;
  onChange: (settings: Partial<GeneratorSettings>) => void;
}) {
  const { t } = useI18n();
  const popoverId = useId();
  const row = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = (width: number) => {
      const narrow = width < collapseWidth;
      if (!narrow && panel.current?.matches(':popover-open')) panel.current.hidePopover();
      setCompact(narrow);
    };
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const button = trigger.current;
    const content = panel.current;
    if (!open || !button || !content) return;
    function position() {
      if (!button || !content) return;
      const edge = 8;
      const gap = 6;
      const anchor = button.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const above = anchor.top - gap - edge;
      const below = clientHeight - anchor.bottom - gap - edge;
      const preferAbove = content.scrollHeight > below && above > below;
      const left = Math.max(edge, Math.min(anchor.left, clientWidth - content.offsetWidth - edge));
      Object.assign(content.style, {
        left: left + 'px',
        top: preferAbove ? 'auto' : anchor.bottom + gap + 'px',
        bottom: preferAbove ? clientHeight - anchor.top + gap + 'px' : 'auto',
        maxHeight: Math.max(0, preferAbove ? above : below) + 'px',
      });
    }
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);

  useEffect(() => {
    if (busy && panel.current?.matches(':popover-open')) panel.current.hidePopover();
  }, [busy]);

  const selected = models.some(model => model.id === settings.modelConfigId) ? settings.modelConfigId ?? '' : '';
  const searchEnabled = searchAvailable && settings.webSearchEnabled;
  const searchHint = !searchAvailable ? t('optimization.skillGenerator.configureTavily')
    : t(searchEnabled ? 'optimization.skillGenerator.disableSearch' : 'optimization.skillGenerator.enableSearch');
  const modelLabel = t('optimization.skillGenerator.modelLabel');
  const scenarioLabel = t('optimization.skillGenerator.scenarioLabel');

  return <div ref={row} className="generator-composer-settings flex min-w-0 items-center gap-2">
    {compact && <Button ref={trigger} type="button" size="sm" variant="outline" className="h-7 text-xs"
      popoverTarget={popoverId} aria-controls={popoverId} aria-expanded={open} disabled={busy}>
      <Settings2 className="size-3.5" aria-hidden />{t('optimization.skillGenerator.moreSettings')}
    </Button>}
    <div ref={panel} id={popoverId} popover={compact ? 'auto' : undefined}
      aria-label={compact ? t('optimization.skillGenerator.moreSettings') : undefined}
      onToggle={event => setOpen(event.newState === 'open')}
      className={compact ? 'generator-settings-popover' : 'min-w-0'}>
      <fieldset disabled={busy} className={'min-w-0 gap-2 ' + (compact ? 'grid' : 'flex items-center')}>
        <label className={compact ? 'grid gap-1 text-xs' : 'flex min-w-0 items-center gap-1 text-xs'}>
          <span className="shrink-0 text-foreground-muted">{modelLabel}</span>
          <select aria-label={modelLabel} value={selected} className="generator-setting-select"
            onChange={event => onChange({ modelConfigId: event.target.value || null })}>
            <option value="">{t('optimization.skillGenerator.defaultModelLabel')}</option>
            {models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
        </label>
        <label className={compact ? 'grid gap-1 text-xs' : 'flex min-w-0 items-center gap-1 text-xs'}>
          <span className="shrink-0 text-foreground-muted">{scenarioLabel}</span>
          <select aria-label={scenarioLabel} value={settings.scenario} className="generator-setting-select"
            onChange={event => onChange({ scenario: event.target.value === 'ops' ? 'ops' : 'general' })}>
            <option value="general">{t('optimization.skillGenerator.generalScenario')}</option>
            <option value="ops">{t('optimization.skillGenerator.operationsScenario')}</option>
          </select>
        </label>
        <span className="inline-flex shrink-0" title={searchHint}>
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs aria-pressed:border-primary aria-pressed:text-primary"
            aria-pressed={searchEnabled} disabled={!searchAvailable} onClick={() => onChange({ webSearchEnabled: !searchEnabled })}>
            <Globe className="size-3.5" aria-hidden />{t('optimization.skillGenerator.webSearch')}
            <span aria-hidden className={'size-1.5 rounded-full ' + (searchAvailable ? 'bg-success' : 'bg-foreground-muted')} />
          </Button>
        </span>
      </fieldset>
    </div>
  </div>;
}

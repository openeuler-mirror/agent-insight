/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';

export interface ConfigOption {
  id: string;
  name: string;
  meta?: string;
}

const prefix = 'evaluation.trajectoryCaseConfig.';

export function ConfigMultiSelect({ label, placeholder, options, selectedIds, onChange, disabled, limit, empty, footer, onOpen }: {
  label: string;
  placeholder: string;
  options: readonly ConfigOption[];
  selectedIds: readonly string[];
  onChange(ids: string[]): void;
  disabled?: boolean;
  limit?: number;
  empty?: string;
  footer?: ReactNode;
  onOpen?(): void;
}) {
  const { t, localeTag } = useI18n();
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !host.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const names = selectedIds.map(id => options.find(option => option.id === id)?.name ?? id);
  const summary = names.length === 0 ? placeholder : names.length > 2
    ? t(prefix + 'selectedNames', { names: names.slice(0, 2).join(t('evaluation.shared.listSeparator')), count: names.length })
    : names.join(t('evaluation.shared.listSeparator'));
  const full = limit !== undefined && selectedIds.length >= limit;

  return <div className="flex min-w-0 items-center gap-2 text-sm">
    <span className="min-w-[52px] shrink-0 text-[11px] font-semibold text-foreground-secondary">{label}</span>
    <div className="relative min-w-0 flex-1" ref={host}
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}>
      <button type="button" ref={trigger} aria-label={label} aria-expanded={open} aria-controls={id} disabled={disabled}
        onClick={() => { if (!open) onOpen?.(); setOpen(value => !value); }}
        className={'flex w-full items-center justify-between gap-2 rounded-md border bg-card px-2.5 py-1.5 text-left text-xs disabled:cursor-not-allowed disabled:opacity-60 ' +
          (selectedIds.length ? 'border-primary-border text-foreground' : 'border-border text-foreground-muted')}>
        <span className="min-w-0 truncate" title={summary}>{summary}</span>
        <span className="flex shrink-0 items-center gap-2">
          {!!selectedIds.length && <span className="rounded-full bg-primary-subtle px-1.5 font-semibold text-primary">
            {selectedIds.length.toLocaleString(localeTag)}
          </span>}
          <ChevronDown className={'size-3 shrink-0 text-foreground-muted' + (open ? ' rotate-180' : '')} aria-hidden />
        </span>
      </button>
      {open && !disabled && <div id={id} className="absolute inset-x-0 top-full z-30 mt-1 max-h-[260px] overflow-auto rounded-md border border-border bg-card p-1 shadow-lg">
        <fieldset className="space-y-0.5">
          <legend className="sr-only">{label}</legend>
          {options.length ? options.map(option => {
            const checked = selectedIds.includes(option.id);
            return <label key={option.id} className={'flex min-w-0 items-center gap-2 rounded px-2 py-1.5 text-xs ' +
              (full && !checked ? 'text-foreground-muted' : 'cursor-pointer hover:bg-background-secondary') +
              (checked ? ' bg-primary-subtle' : '')}>
              <input type="checkbox" checked={checked} disabled={full && !checked}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.click(); } }}
                onChange={() => onChange(checked ? selectedIds.filter(id => id !== option.id) : [...selectedIds, option.id])} />
              <span className="min-w-0 flex-1 truncate" title={option.name}>{option.name}</span>
              {option.meta && <span className="max-w-[55%] shrink-0 truncate text-foreground-muted" title={option.meta}>{option.meta}</span>}
            </label>;
          }) : empty && <p className="px-2 py-2 text-xs text-foreground-muted">{empty}</p>}
        </fieldset>
        {full && <p className="px-2 py-1 text-xs text-foreground-muted">{t(prefix + 'limit', { count: limit })}</p>}
        {footer}
      </div>}
    </div>
  </div>;
}

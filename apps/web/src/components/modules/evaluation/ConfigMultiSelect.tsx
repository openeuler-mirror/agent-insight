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

import { useState, type ReactNode } from 'react';
import { ChoicePopup, ChoiceSearch } from '@/components/shared/ui/choice-select';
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
  const [query, setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase();
  const matches = term ? options.filter(option =>
    [option.name, option.meta].some(text => text?.toLocaleLowerCase().includes(term))) : options;
  const emptyMessage = term ? t('common.choiceEmpty') : empty;
  const names = selectedIds.map(id => options.find(option => option.id === id)?.name ?? id);
  const summary = names.length === 0 ? placeholder : names.length > 2
    ? t(prefix + 'selectedNames', { names: names.slice(0, 2).join(t('evaluation.shared.listSeparator')), count: names.length })
    : names.join(t('evaluation.shared.listSeparator'));
  const full = limit !== undefined && selectedIds.length >= limit;

  return <div className="flex min-w-0 items-center gap-2 text-sm">
    <span className="min-w-[52px] shrink-0 text-[11px] font-semibold text-foreground-secondary">{label}</span>
    <ChoicePopup label={label} text={summary} disabled={disabled}
      className={'h-8 min-w-0 flex-1 text-xs ' + (selectedIds.length ? 'border-primary-border' : 'text-foreground-muted')}
      badge={!!selectedIds.length && <span className="ml-auto shrink-0 rounded-full bg-primary-subtle px-1.5 font-semibold text-primary">
        {selectedIds.length.toLocaleString(localeTag)}
      </span>}
      onOpenChange={open => { setQuery(''); if (open) onOpen?.(); }}>
      {() => <>
        <ChoiceSearch label={label} value={query} onChange={setQuery} />
        <div className="overflow-auto overscroll-contain">
          <fieldset className="space-y-0.5">
            <legend className="sr-only">{label}</legend>
            {matches.length ? matches.map(option => {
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
            }) : emptyMessage && <p role="status" className="px-2 py-2 text-xs text-foreground-muted">{emptyMessage}</p>}
          </fieldset>
          {full && <p className="px-2 py-1 text-xs text-foreground-muted">{t(prefix + 'limit', { count: limit })}</p>}
          {footer}
        </div>
      </>}
    </ChoicePopup>
  </div>;
}

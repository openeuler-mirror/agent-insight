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

import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/shared/utils';

export interface VersionOption<T extends string> {
  value: T;
  label: string;
}

export function VersionSelect<T extends string>({ label, value, onChange, options, active = false, showLabel = true }: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly VersionOption<T>[];
  active?: boolean;
  showLabel?: boolean;
}) {
  return <label className={cn(
    'relative inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors focus-within:outline-none focus-within:ring-2 focus-within:ring-ring',
    active ? 'border-primary-border bg-primary-subtle text-primary' : 'border-border bg-card text-foreground hover:bg-background-secondary',
  )}>
    {showLabel && <span aria-hidden className={cn('shrink-0 font-medium', active ? 'text-primary' : 'text-foreground-muted')}>{label}</span>}
    <span aria-hidden className="max-w-56 truncate">{options.find(item => item.value === value)?.label ?? value}</span>
    <ChevronDown className="size-3 shrink-0 text-foreground-muted" aria-hidden />
    <select className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label={label} value={value}
      onChange={event => {
        const selected = options.find(item => item.value === event.target.value);
        if (selected) onChange(selected.value);
      }}>
      {options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select>
  </label>;
}

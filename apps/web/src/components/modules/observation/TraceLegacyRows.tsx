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

import { cn } from '@/lib/shared/utils';

export const SPAN_KIND_CLASSES: Record<string, { chip: string; bar: string; text: string }> = {
  agent: {
    chip: 'bg-primary-subtle text-primary border-primary/30 dark:border-primary/40',
    bar:  'bg-primary',
    text: 'text-primary',
  },
  task: {
    chip: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-400/30',
    bar:  'bg-sky-500 dark:bg-sky-400',
    text: 'text-sky-700 dark:text-sky-300',
  },
  chain: {
    chip: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-500/10 dark:text-teal-300 dark:border-teal-400/30',
    bar:  'bg-teal-500 dark:bg-teal-400',
    text: 'text-teal-700 dark:text-teal-300',
  },
  tool: {
    chip: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-400/30',
    bar:  'bg-emerald-500 dark:bg-emerald-400',
    text: 'text-emerald-700 dark:text-emerald-300',
  },
  llm: {
    chip: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:border-violet-400/30',
    bar:  'bg-violet-500 dark:bg-violet-400',
    text: 'text-violet-700 dark:text-violet-300',
  },
  skill: {
    chip: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-400/30',
    bar:  'bg-blue-500 dark:bg-blue-400',
    text: 'text-blue-700 dark:text-blue-300',
  },
  user: {
    chip: 'bg-background-secondary text-foreground-muted border-border',
    bar:  'bg-foreground-muted',
    text: 'text-foreground-muted',
  },
  ras: {
    chip: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-400/30',
    bar:  'bg-amber-500 dark:bg-amber-400',
    text: 'text-amber-800 dark:text-amber-300',
  },
};

export function FilterPill(props: {
    label: string;
    options: { value: string; label: string; accentClass?: string }[];
    disabled?: boolean;
} & ({ multiple: true; value: readonly string[]; onChange: (value: string[]) => void }
    | { multiple?: false; value: string; onChange: (value: string) => void })) {
    const { label, options, disabled = false } = props;
    return (
        <div className="flex items-center gap-1.5">
            <span className="text-xs text-foreground-muted font-medium shrink-0">{label}:</span>
            <div className="flex border border-border rounded-md overflow-hidden">
                {options.map((o, idx) => {
                    const isActive = props.multiple
                        ? o.value === 'all' ? props.value.length === 0 : props.value.includes(o.value)
                        : o.value === props.value;
                    return (
                        <button
                            type="button"
                            key={o.value}
                            disabled={disabled}
                            aria-pressed={isActive}
                            onClick={() => {
                                if (props.multiple) {
                                    props.onChange(o.value === 'all' ? []
                                        : isActive ? props.value.filter(value => value !== o.value) : [...props.value, o.value]);
                                } else {
                                    props.onChange(o.value);
                                }
                            }}
                            className={cn(
                                'px-2 py-0.5 text-xs whitespace-nowrap transition-colors',
                                idx < options.length - 1 && 'border-r border-border',
                                isActive
                                    ? cn('bg-primary-subtle font-semibold', o.accentClass || 'text-primary')
                                    : 'bg-background-tertiary text-foreground-muted hover:text-foreground hover:bg-background-secondary',
                                'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                            )}
                        >
                            {o.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export function Sep() {
    return <div className="w-px h-4 bg-border shrink-0" />;
}

export function StatChip({ label, value, isActive, accentClass, onClick, hint }: {
    label: string; value: number | string;
    isActive?: boolean; accentClass?: string; onClick?: () => void; hint?: string;
}) {
    return (
        <div
            onClick={onClick}
            title={hint}
            role={onClick ? 'button' : undefined}
            aria-pressed={onClick ? Boolean(isActive) : undefined}
            tabIndex={onClick ? 0 : undefined}
            onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}
            className={cn(
                'flex items-baseline gap-1.5',
                onClick && 'cursor-pointer px-1.5 py-0.5 rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                onClick && !isActive && 'border-transparent hover:bg-background-tertiary',
                isActive && accentClass ? cn('bg-primary-subtle border-current', accentClass) : '',
            )}
        >
            <span className={cn(
                'text-xs uppercase tracking-wide',
                isActive ? 'font-bold' : 'font-normal',
                isActive && accentClass ? accentClass : 'text-foreground-muted',
            )}>{label}</span>
            <span className={cn(
                'font-semibold text-sm tabular-nums',
                isActive && accentClass ? accentClass : 'text-foreground',
            )}>{value}</span>
        </div>
    );
}

export function GanttBar({ left, width, barClass, faint }: { left: number; width: number; barClass: string; faint?: boolean }) {
    if (width <= 0) return <div className="mx-2 min-w-[60px] flex-1" />;
    return (
        <div className="flex-1 mx-2 relative h-1.5 bg-background-secondary rounded-sm min-w-[60px]">
            <div
                className={cn('absolute h-full rounded-sm transition-[width]', barClass, faint && 'opacity-50')}
                style={{
                    // left/width are derived percentages — only quantitative geometry uses inline style.
                    left: `min(${Math.min(left, 100)}%, calc(100% - 4px))`,
                    width: `max(4px, ${Math.min(width, 100 - left)}%)`,
                }}
            />
        </div>
    );
}

export function TreeConnector({ depth, isLast, prefixBits, compact }: {
    depth: number; isLast: boolean; prefixBits: boolean[]; compact?: boolean;
}) {
    if (depth === 0) return null;
    const width = compact ? 'w-2.5 @min-[960px]/span-tree:w-5' : 'w-5';
    return (
        <div className="flex items-center shrink-0">
            {prefixBits.map((hasLine, i) => (
                <span key={i} className={cn(width, 'shrink-0 flex justify-center')}>
                    {hasLine && <span className="w-px h-8 bg-border -mt-1" />}
                </span>
            ))}
            <span className={cn(width, 'shrink-0 relative h-8 flex items-center')}>
                <span className={cn('absolute left-1/2 top-0 w-px bg-border', isLast ? 'h-4' : 'h-8')} />
                <span className="absolute left-1/2 top-[15px] w-1/2 max-w-2 h-px bg-border" />
            </span>
        </div>
    );
}

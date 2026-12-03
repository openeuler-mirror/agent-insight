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

import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { CATEGORY_ORDER, LLM_PROVIDERS, type LlmProvider, type LlmProviderCategory } from '@/lib/model-provider-catalog';

export function ProviderPicker({
    onPick, onCancel,
}: {
    onPick: (p: LlmProvider) => void;
    onCancel: () => void;
}) {
    const { t } = useI18n();
    const [q, setQ] = useState('');
    const [activeCat, setActiveCat] = useState<LlmProviderCategory | 'all'>('all');

    const filtered = useMemo(() => {
        const query = q.trim().toLowerCase();
        return LLM_PROVIDERS.filter(p => {
            if (activeCat !== 'all' && p.category !== activeCat) return false;
            if (!query) return true;
            return (
                p.label.toLowerCase().includes(query) ||
                p.id.toLowerCase().includes(query) ||
                p.defaultModel.toLowerCase().includes(query) ||
                p.suggestedModels.some(m => m.toLowerCase().includes(query))
            );
        });
    }, [q, activeCat]);

    const grouped = useMemo(() => {
        const byCat: Record<string, LlmProvider[]> = {};
        for (const p of filtered) {
            if (!byCat[p.category]) byCat[p.category] = [];
            byCat[p.category].push(p);
        }
        return byCat;
    }, [filtered]);

    const catCounts = useMemo(() => {
        const c: Record<string, number> = { all: LLM_PROVIDERS.length };
        for (const p of LLM_PROVIDERS) c[p.category] = (c[p.category] || 0) + 1;
        return c;
    }, []);

    return (
        <div style={editCard}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 16, gap: 16 }}>
                <div>
                    <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--foreground)', letterSpacing: '-0.01em' }}>
                        {t('platform.providerPicker.title')}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--foreground-muted)', marginTop: 3 }}>
                        {t('platform.providerPicker.hint')}
                    </div>
                </div>
                <button style={ghostBtn} onClick={onCancel}>{t('platform.providerPicker.back')}</button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
                <div style={{ ...searchWrap, width: 280, maxWidth: '100%' }}>
                    <Search size={14} strokeWidth={2} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--foreground-muted)' }} />
                    <input
                        type="text"
                        aria-label={t('platform.providerPicker.search')}
                        placeholder={t('platform.providerPicker.search')}
                        value={q}
                        onChange={e => setQ(e.target.value)}
                        style={searchInput}
                    />
                </div>
                <div style={chipsWrap}>
                    <FilterChip active={activeCat === 'all'} onClick={() => setActiveCat('all')} count={catCounts.all}>
                        {t('platform.modelRegistry.all')}
                    </FilterChip>
                    {CATEGORY_ORDER.map(c => (
                        <FilterChip
                            key={c}
                            active={activeCat === c}
                            onClick={() => setActiveCat(c)}
                            count={catCounts[c] || 0}
                        >
                            {t('platform.providerPicker.' + c)}
                        </FilterChip>
                    ))}
                </div>
            </div>

            {filtered.length === 0 ? (
                <div style={{ padding: '40px 0', textAlign: 'center', fontSize: 13, color: 'var(--foreground-muted)' }}>
                    {t('platform.providerPicker.empty')}
                </div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
                    {CATEGORY_ORDER.map(cat => {
                        const items = grouped[cat];
                        if (!items || items.length === 0) return null;
                        return (
                            <section key={cat}>
                                <div style={pickerSectionHead}>
                                    <span>{t('platform.providerPicker.' + cat)}</span>
                                    <span style={countPill}>{items.length}</span>
                                </div>
                                <div style={pickerGrid}>
                                    {items.map(p => (
                                        <button
                                            key={p.id}
                                            type="button"
                                            onClick={() => onPick(p)}
                                            style={providerCard}
                                            className="provider-pick-card"
                                        >
                                            <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-primary-subtle text-xs font-semibold text-primary">{p.initials}</span>
                                            <div style={{ minWidth: 0, flex: 1 }}>
                                                <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                    {p.label}
                                                </div>
                                                <div style={{ marginTop: 3, fontSize: 11.5, color: 'var(--foreground-muted)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.suggestedModels.join(' · ') || p.defaultModel}>
                                                    {p.suggestedModels.slice(0, 3).join(' · ') || p.defaultModel || (t('platform.providerPicker.customModel'))}
                                                </div>
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            </section>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

function FilterChip({
    active, onClick, count, children,
}: {
    active: boolean;
    onClick: () => void;
    count?: number;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-pressed={active}
            className="ai-filter-chip"
            data-active={active ? 'true' : 'false'}
            style={chipBase}
        >
            {children}
            {typeof count === 'number' && count > 0 && (
                <span className="ai-filter-chip__count">{count}</span>
            )}
        </button>
    );
}

const countPill: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '1px 8px',
    fontSize: 11,
    fontWeight: 600,
    fontFamily: 'var(--font-mono)',
    color: 'var(--foreground-secondary)',
    background: 'var(--background-secondary)',
    border: '1px solid var(--border)',
    borderRadius: 999,
    lineHeight: 1.5,
};

const pickerSectionHead: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--foreground-secondary)',
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
};

const pickerGrid: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(220px, 100%), 1fr))',
    gap: 10,
};

const providerCard: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    padding: '11px 12px',
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: 10,
    cursor: 'pointer',
    textAlign: 'left',
    fontFamily: 'inherit',
    transition: 'all .12s ease',
    minWidth: 0,
};

const searchWrap: CSSProperties = {
    position: 'relative',
    width: 280,
};

const searchInput: CSSProperties = {
    width: '100%',
    height: 34,
    padding: '0 12px 0 32px',
    border: '1px solid var(--input-border)',
    borderRadius: 8,
    background: 'var(--input-bg)',
    fontSize: 12.5,
    color: 'var(--foreground)',
    outline: 'none',
};

const chipsWrap: CSSProperties = {
    display: 'inline-flex',
    flexWrap: 'wrap',
    gap: 6,
};

const chipBase: CSSProperties = {
    padding: '6px 12px',
    fontSize: 12,
    fontWeight: 500,
    borderRadius: 6,
    cursor: 'pointer',
    fontFamily: 'inherit',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    whiteSpace: 'nowrap',
    lineHeight: 1.4,
};

const ghostBtn: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '6px 12px',
    background: 'var(--card-bg)',
    color: 'var(--foreground-secondary)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 7,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    transition: 'all .12s ease',
    lineHeight: 1.4,
};

const editCard: CSSProperties = {
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: 12,
    padding: '22px 26px',
};

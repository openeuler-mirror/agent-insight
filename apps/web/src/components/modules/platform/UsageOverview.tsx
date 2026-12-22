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

import { useCallback, useEffect, useMemo, useState } from 'react';

import { UsageTrendChart } from './UsageTrendChart';
import { UsageFeatureDrawer } from './UsageFeatureDrawer';
import { createUsageClient, type UsageRange, type UsageSummaryResponse } from '@/lib/api/modules/foundation/usage/usage';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createUsageClient();

const RANGES = (translate: Translate): Array<{ value: UsageRange; label: string }> => ([
    { value: '7', label: translate('usage.usage-overview.7-days') },
    { value: '30', label: translate('usage.usage-overview.30-days') },
    { value: '90', label: translate('usage.usage-overview.90-days') },
    { value: 'all', label: translate('usage.usage-overview.all') },
]);

type SortKey = 'uses-desc' | 'uses-asc' | 'users-desc' | 'label-asc';

const SORTS = (translate: Translate): Array<{ value: SortKey; label: string }> => ([
    { value: 'uses-desc', label: translate('usage.usage-overview.usage-events-highest-to-lowest') },
    { value: 'uses-asc', label: translate('usage.usage-overview.usage-events-lowest-to-highest') },
    { value: 'users-desc', label: translate('usage.usage-overview.active-users-highest-to-lowest') },
    { value: 'label-asc', label: translate('usage.usage-overview.feature-name-a-z') },
]);

export function UsageOverview() {
    const { t: translate, localeTag } = useI18n();
    const [range, setRange] = useState<UsageRange>('7');
    const [sort, setSort] = useState<SortKey>('uses-desc');
    const [data, setData] = useState<UsageSummaryResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState<{ featureKey: string; label: string } | null>(null);
    const [reloadToken, setReloadToken] = useState(0);

    // 切换 range 时取消旧请求，防止旧响应覆盖新状态（Phase3 T4-2）。
    useEffect(() => {
        const ctrl = new AbortController();
        setLoading(true);
        setError(null);

        api.summary(range, ctrl.signal)
            .then((data) => {
                if (ctrl.signal.aborted) return;
                setData(data);
                setLoading(false);
            })
            .catch((failure) => {
                if (ctrl.signal.aborted) return;
                setError(errorMessage(failure));
                setLoading(false);
            });

        return () => ctrl.abort();
    }, [range, reloadToken]);

    // 排序只重排当前数据，不触发重新聚合，也不改变总计。
    const sortedFeatures = useMemo(() => {
        if (!data) return [];
        const rows = [...data.features];
        switch (sort) {
            case 'uses-asc':
                return rows.sort((a, b) => a.uses - b.uses);
            case 'users-desc':
                return rows.sort((a, b) => b.users - a.users);
            case 'label-asc':
                return rows.sort((a, b) => a.label.localeCompare(b.label, localeTag));
            default:
                return rows.sort((a, b) => b.uses - a.uses);
        }
    }, [data, sort, localeTag]);

    const retry = useCallback(() => setReloadToken((t) => t + 1), []);

    return (
        <div style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1200 }}>
            <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
                <div>
                    <h1 style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>{translate('usage.usage-overview.platform-usage')}</h1>
                    <p style={{ fontSize: 'var(--text-sm)', color: 'var(--foreground-muted)', margin: '4px 0 0' }}>
                        {translate('usage.usage-overview.view-how-users-interact-with-platform-features-asia')}
                    </p>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                    {RANGES(translate).map((r) => (
                        <button
                            key={r.value}
                            onClick={() => setRange(r.value)}
                            data-active={range === r.value}
                            className="ai-filter-chip"
                        >
                            {r.label}
                        </button>
                    ))}
                </div>
            </header>

            {data && !loading && (
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--foreground-muted)' }}>
                    {translate('usage.usage-overview.period')}{data.from ?? '—'}{" "}{translate('usage.usage-overview.to')}{" "}{data.to}
                </div>
            )}

            {error && (
                <div
                    style={{
                        border: '1px solid var(--error-subtle-border)',
                        background: 'var(--error-subtle)',
                        color: 'var(--error-foreground)',
                        borderRadius: 'var(--radius-md)',
                        padding: '12px 14px',
                        fontSize: 'var(--text-sm)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                    }}
                >
                    <span>{error}</span>
                    <button onClick={retry} className="ai-chip" style={{ cursor: 'pointer' }}>
                        {translate('usage.usage-overview.retry')}
                    </button>
                </div>
            )}

            {loading && <div style={{ color: 'var(--foreground-muted)', fontSize: 'var(--text-sm)' }}>{translate('usage.usage-overview.loading')}</div>}

            {data && !loading && !error && (
                <>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
                        <KpiCard label={translate('usage.usage-overview.active-users')} value={data.kpis.users} />
                        <KpiCard label={translate('usage.usage-overview.usage-events')} value={data.kpis.uses} />
                    </div>

                    <Card>
                        <CardHeader title={translate('usage.usage-overview.daily-usage-trend')} subtitle={translate('usage.usage-overview.usage-events')} />
                        <UsageTrendChart points={data.trend} />
                    </Card>

                    <Card>
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 12,
                                flexWrap: 'wrap',
                                marginBottom: 12,
                            }}
                        >
                            <div>
                                <div style={{ fontSize: 'var(--text-base)', fontWeight: 600 }}>{translate('usage.usage-overview.feature-usage-ranking')}</div>
                                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--foreground-muted)', marginTop: 2 }}>
                                    {translate('usage.usage-overview.total')}{" "}{data.features.length}{" "}{translate('usage.usage-overview.tracked-features-select-a-row-for-trends-and')}
                                </div>
                            </div>
                            <select
                                value={sort}
                                onChange={(e) => setSort(e.target.value as SortKey)}
                                aria-label={translate('usage.usage-overview.sort-by')}
                                style={{
                                    border: '1px solid var(--input-border)',
                                    background: 'var(--input-bg)',
                                    color: 'var(--foreground)',
                                    borderRadius: 'var(--radius-sm)',
                                    padding: '6px 8px',
                                    fontSize: 'var(--text-sm)',
                                }}
                            >
                                {SORTS(translate).map((s) => (
                                    <option key={s.value} value={s.value}>
                                        {s.label}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--text-sm)' }}>
                                <thead>
                                    <tr style={{ color: 'var(--foreground-muted)', textAlign: 'left' }}>
                                        <Th style={{ width: 60 }}>{translate('usage.usage-overview.rank')}</Th>
                                        <Th>{translate('usage.usage-overview.feature')}</Th>
                                        <Th align="right">{translate('usage.usage-overview.usage-events')}</Th>
                                        <Th align="right">{translate('usage.usage-overview.active-users')}</Th>
                                        <Th style={{ width: 90 }} />
                                    </tr>
                                </thead>
                                <tbody>
                                    {sortedFeatures.map((f, i) => (
                                        <tr
                                            key={f.featureKey}
                                            onClick={() => setSelected({ featureKey: f.featureKey, label: f.label })}
                                            style={{ cursor: 'pointer', borderTop: '1px solid var(--border)' }}
                                        >
                                            <Td style={{ color: 'var(--foreground-muted)', fontVariantNumeric: 'tabular-nums' }}>
                                                {i + 1}
                                            </Td>
                                            <Td>{f.label}</Td>
                                            <Td align="right" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                                {f.uses.toLocaleString()}
                                            </Td>
                                            <Td align="right" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                                {f.users.toLocaleString()}
                                            </Td>
                                            <Td align="right">
                                                <button
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setSelected({ featureKey: f.featureKey, label: f.label });
                                                    }}
                                                    className="ai-chip"
                                                    style={{ cursor: 'pointer' }}
                                                >
                                                    {translate('usage.usage-overview.view-details')}
                                                </button>
                                            </Td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Card>
                </>
            )}

            {selected && (
                <UsageFeatureDrawer
                    featureKey={selected.featureKey}
                    label={selected.label}
                    range={range}
                    onClose={() => setSelected(null)}
                />
            )}
        </div>
    );
}

function KpiCard({ label, value }: { label: string; value: number }) {
    return (
        <div
            style={{
                border: '1px solid var(--card-border)',
                borderRadius: 'var(--radius-lg)',
                background: 'var(--card-bg)',
                padding: '16px 18px',
            }}
        >
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--foreground-muted)' }}>{label}</div>
            <div style={{ fontSize: 30, fontWeight: 600, fontVariantNumeric: 'tabular-nums', marginTop: 6 }}>
                {value.toLocaleString()}
            </div>
        </div>
    );
}

function Card({ children }: { children: React.ReactNode }) {
    return (
        <section
            style={{
                border: '1px solid var(--card-border)',
                borderRadius: 'var(--radius-lg)',
                background: 'var(--card-bg)',
                padding: 18,
            }}
        >
            {children}
        </section>
    );
}

function CardHeader({ title, subtitle }: { title: string; subtitle?: string }) {
    return (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
            <div style={{ fontSize: 'var(--text-base)', fontWeight: 600 }}>{title}</div>
            {subtitle && (
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 'var(--text-sm)',
                        color: 'var(--foreground-muted)',
                    }}
                >
                    <span
                        style={{
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            background: 'var(--primary)',
                            flexShrink: 0,
                        }}
                    />
                    {subtitle}
                </div>
            )}
        </div>
    );
}

function Th({
    children,
    align = 'left',
    style,
}: {
    children?: React.ReactNode;
    align?: 'left' | 'right';
    style?: React.CSSProperties;
}) {
    return <th style={{ padding: '8px 10px', textAlign: align, fontWeight: 500, ...style }}>{children}</th>;
}

function Td({
    children,
    align = 'left',
    style,
}: {
    children?: React.ReactNode;
    align?: 'left' | 'right';
    style?: React.CSSProperties;
}) {
    return <td style={{ padding: '10px', textAlign: align, ...style }}>{children}</td>;
}

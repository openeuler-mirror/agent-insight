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

import { useEffect, useState } from 'react';

import { UsageTrendChart } from './UsageTrendChart';
import { createUsageClient, type UsageFeatureResponse, type UsageRange } from '@/lib/api/modules/foundation/usage/usage';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createUsageClient();

const RANGE_LABEL = (translate: Translate): Record<UsageRange, string> => ({ '7': translate('usage.usage-feature-drawer.last-7-days'), '30': translate('usage.usage-feature-drawer.last-30-days'), '90': translate('usage.usage-feature-drawer.last-90-days'), all: translate('usage.usage-feature-drawer.all') });

interface Props {
    featureKey: string;
    label: string;
    range: UsageRange;
    onClose: () => void;
}

export function UsageFeatureDrawer({ featureKey, label, range, onClose }: Props) {
    const { t: translate } = useI18n();
    const [data, setData] = useState<UsageFeatureResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    // range 变化时已打开的抽屉同步刷新（Phase3 T4-3）。
    useEffect(() => {
        const ctrl = new AbortController();
        setLoading(true);
        setError(null);

        api.detail(featureKey, range, ctrl.signal)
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
    }, [featureKey, range]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return (
        <div
            style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', justifyContent: 'flex-end' }}
            onClick={onClose}
        >
            <div style={{ position: 'absolute', inset: 0, background: 'color-mix(in srgb, var(--foreground) 28%, transparent)' }} />
            <aside
                onClick={(e) => e.stopPropagation()}
                style={{
                    position: 'relative',
                    width: 'min(560px, 100%)',
                    background: 'var(--card-bg)',
                    borderLeft: '1px solid var(--card-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflowY: 'auto',
                }}
            >
                <header
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '16px 20px',
                        borderBottom: '1px solid var(--card-border)',
                        position: 'sticky',
                        top: 0,
                        background: 'var(--card-bg)',
                    }}
                >
                    <div>
                        <div style={{ fontSize: 'var(--text-base)', fontWeight: 600 }}>{label}{" "}{translate('usage.usage-feature-drawer.usage-details')}</div>
                        <div style={{ fontSize: 'var(--text-sm)', color: 'var(--foreground-muted)', marginTop: 2 }}>
                            {translate('usage.usage-feature-drawer.usage-events-and-active-users')}{" "}{RANGE_LABEL(translate)[range]}
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        aria-label={translate('usage.usage-feature-drawer.close')}
                        style={{
                            border: '1px solid var(--border)',
                            background: 'transparent',
                            borderRadius: 'var(--radius-sm)',
                            width: 28,
                            height: 28,
                            cursor: 'pointer',
                            color: 'var(--foreground-secondary)',
                            flexShrink: 0,
                        }}
                    >
                        ×
                    </button>
                </header>

                <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>
                    {loading && <div style={{ color: 'var(--foreground-muted)', fontSize: 'var(--text-sm)' }}>{translate('usage.usage-feature-drawer.loading')}</div>}
                    {error && <div role="alert" style={{ color: 'var(--error)', fontSize: 'var(--text-sm)' }}>{error}</div>}

                    {data && !loading && (
                        <>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                                <Kpi label={translate('usage.usage-feature-drawer.usage-events')} value={data.kpis.uses} />
                                <Kpi label={translate('usage.usage-feature-drawer.active-users')} value={data.kpis.users} />
                            </div>

                            <section>
                                <div
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        marginBottom: 10,
                                    }}
                                >
                                    <SectionTitle inline>{translate('usage.usage-feature-drawer.daily-usage-trend')}</SectionTitle>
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
                                        {translate('usage.usage-feature-drawer.usage-events')}
                                    </div>
                                </div>
                                <UsageTrendChart points={data.trend} height={170} />
                            </section>

                            <section>
                                <SectionTitle>{translate('usage.usage-feature-drawer.breakdown-by-action')}</SectionTitle>
                                {data.behaviorBreakdown.length === 0 ? (
                                    <div style={{ color: 'var(--foreground-muted)', fontSize: 'var(--text-sm)' }}>{translate('usage.usage-feature-drawer.data-not-available')}</div>
                                ) : (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        {data.behaviorBreakdown.map((b) => {
                                            const max = Math.max(1, ...data.behaviorBreakdown.map((x) => x.count));
                                            return (
                                                <div key={b.eventKey}>
                                                    <div
                                                        style={{
                                                            display: 'flex',
                                                            justifyContent: 'space-between',
                                                            fontSize: 'var(--text-sm)',
                                                            marginBottom: 4,
                                                        }}
                                                    >
                                                        <span>{b.label}</span>
                                                        <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--foreground-secondary)' }}>
                                                            {b.count.toLocaleString()}
                                                        </span>
                                                    </div>
                                                    <div style={{ height: 6, background: 'var(--background-secondary)', borderRadius: 3 }}>
                                                        <div
                                                            style={{
                                                                width: `${(b.count / max) * 100}%`,
                                                                height: '100%',
                                                                background: 'var(--primary)',
                                                                borderRadius: 3,
                                                            }}
                                                        />
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>
                        </>
                    )}
                </div>
            </aside>
        </div>
    );
}

function Kpi({ label, value }: { label: string; value: number }) {
    return (
        <div
            style={{
                border: '1px solid var(--card-border)',
                borderRadius: 'var(--radius-md)',
                padding: '12px 14px',
                background: 'var(--background-secondary)',
            }}
        >
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--foreground-muted)' }}>{label}</div>
            <div style={{ fontSize: 24, fontWeight: 600, fontVariantNumeric: 'tabular-nums', marginTop: 4 }}>
                {value.toLocaleString()}
            </div>
        </div>
    );
}

function SectionTitle({ children, inline }: { children: React.ReactNode; inline?: boolean }) {
    return (
        <div
            style={{
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
                marginBottom: inline ? 0 : 10,
                color: 'var(--foreground-secondary)',
            }}
        >
            {children}
        </div>
    );
}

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

import { getServerI18n } from '@/i18n/server';
import { WorkspaceTopBar } from './WorkspaceShell';

const features = {
    optapi: { title: 'nav.optapi', withDescriptions: true },
    security: { title: 'nav.security', withDescriptions: true },
    'skill-release': { title: 'nav.skillRelease', withDescriptions: false },
    channels: { title: 'nav.accessChannels', withDescriptions: false },
    health: { title: 'nav.accessHealth', withDescriptions: false },
    webhooks: { title: 'nav.accessWebhooks', withDescriptions: false },
} as const;

export async function FeaturePreviewPage({ feature }: { feature: keyof typeof features }) {
    const { t } = await getServerI18n();
    const spec = features[feature];
    const title = t(spec.title);
    const key = 'featurePreview.' + feature;
    const tagline = t(key + '.tagline');
    const capabilities = [1, 2, 3].map(index => ({
        label: t(key + '.' + index + '.label'),
        desc: spec.withDescriptions ? t(key + '.' + index + '.description') : undefined,
    }));
    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <WorkspaceTopBar title={title} />
            <div style={{ width: '100%', padding: '24px 24px', maxWidth: 880, margin: '0 auto' }}>
                <div
                    style={{
                        background: 'var(--card-bg)',
                        border: '1px solid var(--card-border)',
                        borderRadius: 12,
                        padding: '36px 32px',
                        textAlign: 'center',
                    }}
                >
                    <div
                        style={{
                            width: 56,
                            height: 56,
                            margin: '0 auto 14px',
                            borderRadius: 14,
                            background: 'var(--primary-subtle)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--primary)',
                        }}
                    >
                        <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M12 7v5l3 2" />
                        </svg>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 6 }}>
                        {t('topbar.comingSoon')}
                    </div>
                    <div style={{ fontSize: 17, fontWeight: 600, color: 'var(--foreground)', marginBottom: 4 }}>{title}</div>
                    {tagline && (
                        <div style={{ fontSize: 12, color: 'var(--foreground-muted)', maxWidth: 540, margin: '0 auto', lineHeight: 1.6 }}>
                            {tagline}
                        </div>
                    )}
                    <div
                        style={{
                            margin: '20px auto 0',
                            maxWidth: 540,
                            padding: '12px 14px',
                            background: 'var(--background-secondary)',
                            border: '1px dashed var(--border)',
                            borderRadius: 9,
                            fontSize: 11.5,
                            color: 'var(--foreground-secondary)',
                            lineHeight: 1.7,
                        }}
                    >
                        {t('comingSoon.body')}
                    </div>
                </div>

                {capabilities && capabilities.length > 0 && (
                    <div style={{ marginTop: 20 }}>
                        <div style={{ fontSize: 11, color: 'var(--foreground-muted)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 10 }}>
                            {t('featurePreview.roadmap')}
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 9 }}>
                            {capabilities.map(c => (
                                <div
                                    key={c.label}
                                    style={{
                                        background: 'var(--card-bg)',
                                        border: '1px solid var(--card-border)',
                                        borderRadius: 9,
                                        padding: '11px 13px',
                                    }}
                                >
                                    <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--foreground)', marginBottom: 4 }}>
                                        {c.label}
                                    </div>
                                    {c.desc && (
                                        <div style={{ fontSize: 11, color: 'var(--foreground-muted)', lineHeight: 1.5 }}>
                                            {c.desc}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </main>
    );
}

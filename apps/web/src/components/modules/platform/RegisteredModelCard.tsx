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

import type { CSSProperties } from 'react';
import { BadgeCheck, Check, CircleCheck, KeyRound, Loader2, Pencil, Trash2, XCircle } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { ModelSummary } from '@/lib/api/modules/foundation/model-config/model-config';
import { resolveCatalogProvider } from '@/lib/modules/platform/model-provider-catalog';
import { ModelProviderLogo } from './ModelProviderLogo';

export function RegisteredModelCard({ model, active, provider, initials, disabled, health, activate, edit, remove }: {
    model: ModelSummary;
    active: boolean;
    provider: string;
    initials: string;
    disabled: boolean;
    health?: 'checking' | 'cancelled' | 'success' | 'failed' | 'timeout';
    activate(): void;
    edit(): void;
    remove(): void;
}) {
    const { t } = useI18n();
    const logo = resolveCatalogProvider(model.provider, model.baseUrl)?.logoSlug;
    return (
        <article className="grid-cols-[auto_minmax(0,1fr)] @min-[590px]/model-card:grid-cols-[auto_minmax(0,1fr)_auto]" style={{
            ...modelCard,
            borderColor: active ? 'var(--primary-subtle-border)' : 'var(--card-border)',
            background: active ? 'linear-gradient(180deg, var(--primary-subtle) 0%, var(--card-bg) 56px)' : 'var(--card-bg)',
        }}>
            {active && <span aria-hidden style={activeStripe} />}
            <ModelProviderLogo key={logo} slug={logo} initials={initials} size={48} radius={12} />
            <div className="min-w-0">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                    <span style={modelName}>{model.name}</span>
                    {active && <span style={badgeDefault}><BadgeCheck size={11} aria-hidden />{t('platform.modelRegistry.currentDefault')}</span>}
                    {health === 'success' && <span style={badgeHealthy}><span style={dotPulse} />{t('platform.modelRegistry.connectionHealthy')}</span>}
                    {health === 'checking' && <span style={badgeChecking}><Loader2 className="animate-spin" size={11} aria-hidden />{t('platform.modelRegistry.connectionChecking')}</span>}
                    {(health === 'failed' || health === 'timeout' || health === 'cancelled') && <span role={health === 'cancelled' ? 'status' : 'alert'}
                        className="break-words" style={badgeFailed}><XCircle size={11} aria-hidden />
                        {t(health === 'timeout' ? 'platform.modelRegistry.connectionTimedOut' : health === 'failed' ? 'platform.modelRegistry.connectionFailed' : 'platform.modelConfiguration.cancelled')}</span>}
                    {!health && !model.credentialConfigured && <span style={badgeWarn}>{t('platform.modelConfiguration.unconfigured')}</span>}
                </div>
                <div style={metaRow}>
                    <span style={metaItem}><span style={metaLabel}>{t('platform.modelConfiguration.provider')}</span>
                        <span style={{ ...metaValue, fontFamily: 'var(--font-mono)', fontSize: 12 }}>{provider}</span></span>
                    <span style={metaSep} aria-hidden />
                    <span style={metaItem}><span style={metaLabel}>{t('dashboard.model')}</span>
                        <span style={{ ...metaValue, fontFamily: 'var(--font-mono)', fontSize: 12 }}>{model.model || '—'}</span></span>
                    {model.baseUrl && <>
                        <span style={metaSep} aria-hidden />
                        <span style={metaItem}><span style={metaLabel}>Base URL</span>
                            <span style={{ ...metaValue, fontFamily: 'var(--font-mono)', fontSize: 12, maxWidth: 'min(280px, 48vw)' }} title={model.baseUrl}>{model.baseUrl}</span>
                        </span>
                    </>}
                </div>
                <div style={apiKeyRow}><KeyRound size={12} aria-hidden style={{ color: 'var(--primary)' }} />
                    {model.apiKeyConfigured === undefined
                        ? <span className="text-xs">{t(model.credentialConfigured ? 'platform.modelConfiguration.configured' : 'platform.modelConfiguration.unconfigured')}</span>
                        : model.apiKeyConfigured
                            ? <span className="text-xs font-mono"><span aria-hidden>••••••••</span>
                                <span className="sr-only">{t('platform.modelRegistry.apiKeyConfigured')}</span></span>
                            : <span className="text-xs font-mono text-foreground-muted">{t('platform.modelRegistry.apiKeyNotSet')}</span>}
                    {typeof model.customHeaderCount === 'number' && model.customHeaderCount > 0 && <span className="text-xs text-foreground-muted">
                        · {t('platform.modelRegistry.customHeaderCount', { count: model.customHeaderCount })}
                    </span>}
                </div>
            </div>
            <div className="col-start-2 flex-wrap @min-[590px]/model-card:col-start-auto @min-[590px]/model-card:flex-nowrap
                @min-[590px]/model-card:border-l @min-[590px]/model-card:border-dashed @min-[590px]/model-card:border-border @min-[590px]/model-card:pl-4" style={cardActions}>
                {active ? <button type="button" style={inUseBtn} disabled><CircleCheck size={13} aria-hidden />{t('platform.modelConfiguration.current')}</button>
                    : <button type="button" style={ghostBtn} disabled={disabled} onClick={activate}><Check size={13} aria-hidden />{t('platform.modelConfiguration.setAsDefault')}</button>}
                <button type="button" style={ghostBtn} disabled={disabled} onClick={edit}><Pencil size={13} aria-hidden />{t('common.edit')}</button>
                <button type="button" style={dangerBtn} disabled={disabled} onClick={remove}><Trash2 size={13} aria-hidden />{t('common.delete')}</button>
            </div>
        </article>
    );
}

const modelCard: CSSProperties = {
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: 12,
    padding: '18px 22px',
    display: 'grid',
    gap: 16,
    alignItems: 'center',
    transition: 'all .15s ease',
    position: 'relative',
    overflow: 'hidden',
};

const activeStripe: CSSProperties = {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
    background: 'var(--primary)',
};

const modelName: CSSProperties = {
    fontSize: 16,
    fontWeight: 600,
    color: 'var(--foreground)',
    letterSpacing: '-0.01em',
};

const badgeBase: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    fontSize: 10.5,
    fontWeight: 600,
    borderRadius: 999,
    lineHeight: 1.5,
    letterSpacing: '0.01em',
};

const badgeDefault: CSSProperties = {
    ...badgeBase,
    background: 'var(--primary)',
    color: 'var(--primary-foreground)',
};

const badgeHealthy: CSSProperties = {
    ...badgeBase,
    background: 'var(--success-subtle)',
    color: 'var(--success)',
};

const badgeWarn: CSSProperties = {
    ...badgeBase,
    background: 'var(--warning-subtle)',
    color: 'var(--warning)',
};

const badgeChecking: CSSProperties = {
    ...badgeBase,
    background: 'var(--primary-subtle)',
    color: 'var(--primary)',
};

const badgeFailed: CSSProperties = {
    ...badgeBase,
    background: 'var(--error-subtle)',
    color: 'var(--error)',
};

const dotPulse: CSSProperties = {
    width: 5,
    height: 5,
    background: 'var(--success)',
    borderRadius: '50%',
};

const metaRow: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
    marginBottom: 10,
    fontSize: 12.5,
    color: 'var(--foreground-secondary)',
};

const metaItem: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
};

const metaLabel: CSSProperties = {
    fontSize: 10.5,
    fontWeight: 500,
    color: 'var(--foreground-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
};

const metaValue: CSSProperties = {
    color: 'var(--foreground)',
    fontWeight: 500,
    maxWidth: 280,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
};

const metaSep: CSSProperties = {
    width: 1,
    height: 11,
    background: 'var(--border)',
};

const apiKeyRow: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    padding: '5px 10px',
    background: 'var(--background-secondary)',
    border: '1px solid var(--border)',
    borderRadius: 7,
    color: 'var(--foreground-secondary)',
    maxWidth: 'fit-content',
};

const cardActions: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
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

const inUseBtn: CSSProperties = {
    ...ghostBtn,
    background: 'var(--success-subtle)',
    color: 'var(--success)',
    borderColor: 'var(--success-subtle-border)',
    cursor: 'default',
};

const dangerBtn: CSSProperties = {
    ...ghostBtn,
    color: 'var(--foreground-secondary)',
};

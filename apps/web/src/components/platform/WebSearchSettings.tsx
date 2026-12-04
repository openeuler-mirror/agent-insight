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

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import {
    Globe,
    Save,
    Check,
    Info,
    BookOpen,
    ExternalLink,
    Wrench,
    CircleCheck,
    Search,
} from 'lucide-react';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { createModelConfigClient, type ModelSettings } from '@/lib/api/model-config';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';

const api = createModelConfigClient();
type Provider = ModelSettings['searchProvider'];
type Status = { type: 'info' | 'success' | 'error'; msg: string };
const loginPath = '/login?' + new URLSearchParams({ returnTo: '/modelconfig/web-search' });

export function WebSearchSettings({ projectId }: { projectId: string }) {
    const { t } = useI18n();
    return <>
        <WorkspaceTopBar title={t('nav.webSearch')} />
        <WebSearchConfig key={projectId} projectId={projectId} />
    </>;
}

function WebSearchConfig({ projectId }: { projectId: string }) {
    const { t } = useI18n();
    const router = useRouter();
    const [snapshot, setSnapshot] = useState<ModelSettings>();
    const [provider, setProvider] = useState<Provider>('none');
    const [apiKey, setApiKey] = useState('');
    const [status, setStatus] = useState<Status>();
    const [revision, retryRead] = useState(0);
    const write = useRef<AbortController>(undefined);
    const isSaving = status?.type === 'info';

    useEffect(() => {
        const controller = new AbortController();
        api.getSettings(projectId, controller.signal).then(data => {
            if (controller.signal.aborted) return;
            setSnapshot(data);
            setProvider(data.searchProvider);
        }, failure => {
            if (controller.signal.aborted) return;
            if (failure instanceof ApiRequestError && failure.status === 401) router.replace(loginPath);
            else setStatus({ type: 'error', msg: errorMessage(failure) });
        });
        return () => controller.abort();
    }, [projectId, revision, router]);

    useEffect(() => () => write.current?.abort(), []);

    useEffect(() => {
        if (status?.type !== 'success') return;
        const timer = window.setTimeout(() => setStatus(undefined), 3000);
        return () => window.clearTimeout(timer);
    }, [status]);

    async function onSave() {
        if (!snapshot || write.current) return;
        const request = new AbortController();
        write.current = request;
        setStatus({ type: 'info', msg: t('platform.webSearch.saving') });
        try {
            const key = apiKey.trim();
            const next = await api.updateSettings(projectId, {
                action: 'setSearch', provider,
                ...(provider === 'none' ? { apiKey: null } : key ? { apiKey: key } : {}),
            }, request.signal);
            if (request.signal.aborted) return;
            setSnapshot(next);
            setProvider(next.searchProvider);
            setApiKey('');
            setStatus({ type: 'success', msg: t('platform.modelConfiguration.savedTheseSettingsApplyToTheNextSkill') });
        } catch (failure) {
            if (request.signal.aborted) return;
            if (failure instanceof ApiRequestError && failure.status === 401) router.replace(loginPath);
            else setStatus({ type: 'error', msg: errorMessage(failure) });
        } finally {
            write.current = undefined;
        }
    }

    const configured = snapshot?.searchProvider === 'tavily' && snapshot.searchCredentialConfigured;
    if (!snapshot) {
        return <div style={pageWrap}>{status?.type === 'error'
            ? <><StatusBar status={status} /><button type="button" className="ai-btn-s"
                onClick={() => { setStatus(undefined); retryRead(value => value + 1); }}>{t('platform.webSearch.reload')}</button></>
            : <p role="status">{t('platform.modelConfiguration.loadingWebSearchSettings')}</p>}
        </div>;
    }
    const draftConfigured = provider === 'tavily' && (configured || apiKey.trim().length > 0);

    return (
        <div style={pageWrap}>
            <form method="post" style={pageInner} onSubmit={event => { event.preventDefault(); void onSave(); }}>
                {status && <StatusBar status={status} />}

                {/* === Page intro: description + primary CTA === */}
                <div style={introRow}>
                    <p style={descText}>
                        {t('platform.webSearch.description')}
                    </p>
                    <button
                        type="submit"
                        disabled={isSaving}
                        style={isSaving ? primaryBtnDisabled : primaryBtn}
                    >
                        <Save size={14} strokeWidth={2.4} />
                        {t(isSaving ? 'platform.webSearch.saving' : 'common.save')}
                    </button>
                </div>

                {/* === Body: 2-column with right sidebar === */}
                <div className="grid items-start gap-[22px] lg:grid-cols-[minmax(0,1fr)_300px]">
                    {/* --- Main column --- */}
                    <div style={mainCol}>
                        <div style={sectionHeading}>
                            <Globe size={14} strokeWidth={2.2} style={{ color: 'var(--primary)' }} />
                            <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--foreground)' }}>
                                {t('nav.webSearch')}
                            </span>
                            <span style={draftConfigured ? badgeHealthy : badgeWarn}>
                                {draftConfigured ? <Check size={11} strokeWidth={2.5} /> : null}
                                {draftConfigured
                                    ? (t('platform.webSearch.ready'))
                                    : (t('platform.webSearch.unconfigured'))}
                            </span>
                            <span style={{ flex: 1 }} />
                            <span style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>
                                {t('platform.webSearch.effectiveNextTurn')}
                            </span>
                        </div>

                        <section style={editCard}>
                            <div className="grid gap-x-[18px] gap-y-3.5 sm:grid-cols-2">
                                <Field label={t('platform.webSearch.provider')} fieldId="web-search-provider">
                                    <select
                                        id="web-search-provider"
                                        value={provider}
                                        disabled={isSaving}
                                        onChange={event => {
                                            setProvider(event.target.value === 'tavily' ? 'tavily' : 'none');
                                            setStatus(undefined);
                                        }}
                                        style={inputStyle}
                                    >
                                        <option value="none">{t('platform.webSearch.disabled')}</option>
                                        <option value="tavily">Tavily</option>
                                    </select>
                                </Field>

                                {provider === 'tavily' ? (
                                    <Field label={t('platform.webSearch.apiKeyLabel')} fieldId="web-search-api-key">
                                        <input
                                            id="web-search-api-key"
                                            type="password"
                                            autoComplete="new-password"
                                            maxLength={16384}
                                            disabled={isSaving}
                                            value={apiKey}
                                            onChange={event => { setApiKey(event.target.value); setStatus(undefined); }}
                                            placeholder={snapshot.searchCredentialConfigured ? t('platform.modelConfiguration.configuredLeaveBlankToKeep') : 'tvly-…'}
                                            style={{ ...inputStyle, fontFamily: 'var(--font-mono, ui-monospace, monospace)' }}
                                        />
                                        {snapshot.searchCredentialConfigured && (
                                            <div style={{ marginTop: 6, fontSize: 11.5, color: 'var(--foreground-muted)' }}>
                                                {t('platform.modelConfiguration.configuredLeaveBlankToKeep')}
                                            </div>
                                        )}
                                    </Field>
                                ) : (
                                    <Field label={t('platform.webSearch.status')}>
                                        <div style={{ fontSize: 12.5, color: 'var(--foreground-muted)', padding: '8px 0' }}>
                                            {t('platform.webSearch.currentlyDisabled')}
                                        </div>
                                    </Field>
                                )}

                                {provider === 'tavily' && (
                                    <div style={{ gridColumn: '1 / -1' }}>
                                        <Field label={t('platform.webSearch.notes')}>
                                            <div style={{ fontSize: 12, color: 'var(--foreground-secondary)', lineHeight: 1.7 }}>
                                                <a href="https://tavily.com" target="_blank" rel="noopener noreferrer" style={linkStyle}>{t('platform.webSearch.tavilyApiKey')} <ExternalLink size={11} strokeWidth={2} style={{ verticalAlign: 'text-top' }} /></a>
                                                <div>{t('platform.webSearch.apiKeyHelp')}</div>
                                            </div>
                                        </Field>
                                    </div>
                                )}
                            </div>
                        </section>

                        {/* Footer hint */}
                        <div style={hintBox}>
                            <div style={hintIcon}><Info size={16} /></div>
                            <div style={{ flex: 1, fontSize: 12.5, color: 'var(--foreground-secondary)', lineHeight: 1.6 }}>
                                <b style={{ color: 'var(--foreground)', fontWeight: 600 }}>{t('platform.webSearch.tip')}</b> · {t('platform.webSearch.applyHint')}
                            </div>
                        </div>
                    </div>

                    {/* --- Right sidebar --- */}
                    <aside style={sideCol}>
                        <CurrentStatusPanel
                            configured={configured}
                            provider={snapshot.searchProvider}
                            t={t}
                        />
                        <ToolReferencePanel t={t} />
                        <DocsPanel t={t} />
                    </aside>
                </div>
            </form>
        </div>
    );
}

/* ====================== Sub-components ====================== */

function StatusBar({ status }: { status: Status }) {
    const tone = status.type === 'success'
        ? { bg: 'var(--success-subtle)', fg: 'var(--success)', border: 'var(--success-subtle-border)' }
        : status.type === 'error'
            ? { bg: 'var(--error-subtle)', fg: 'var(--error)', border: 'var(--error-subtle-border)' }
            : { bg: 'var(--primary-subtle)', fg: 'var(--primary)', border: 'var(--primary-subtle-border)' };
    return (
        <div role={status.type === 'error' ? 'alert' : 'status'} style={{
            padding: '8px 12px',
            marginBottom: 14,
            borderRadius: 8,
            background: tone.bg,
            color: tone.fg,
            border: `1px solid ${tone.border}`,
            fontSize: 12,
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
        }}>
            {status.type === 'success' && <Check size={13} strokeWidth={2.5} />}
            {status.msg}
        </div>
    );
}

function CurrentStatusPanel({
    configured, provider, t,
}: {
    configured: boolean;
    provider: Provider;
    t: Translate;
}) {
    return (
        <section style={panelCard}>
            <header style={panelHeader}>
                <CircleCheck size={13} strokeWidth={2.2} style={{ color: configured ? 'var(--success)' : 'var(--foreground-muted)' }} />
                <span>{t('platform.webSearch.currentSettings')}</span>
            </header>
            <ul style={panelKv}>
                <KvRow
                    label={t('platform.webSearch.provider')}
                    value={provider === 'tavily' ? 'Tavily' : t('platform.webSearch.inactive')}
                    bold
                />
                <KvRow
                    label={t('platform.webSearch.apiKey')}
                    value={configured ? t('platform.modelConfiguration.configured') : t('platform.webSearch.notSet')}
                    mono
                />
                <KvRow
                    label={t('platform.webSearch.scope')}
                    value={t('platform.webSearch.currentAccount')}
                />
                <KvRow
                    label={t('platform.webSearch.tools')}
                    value="Tavily Search"
                    mono
                />
            </ul>
        </section>
    );
}

function ToolReferencePanel({ t }: { t: Translate }) {
    return (
        <section style={panelCard}>
            <header style={panelHeader}>
                <Wrench size={13} strokeWidth={2.2} style={{ color: 'var(--foreground-secondary)' }} />
                <span>{t('platform.webSearch.toolReference')}</span>
            </header>
            <ul style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 0, margin: 0, listStyle: 'none' }}>
                <li>
                    <div style={toolName}>
                        <Search size={11} strokeWidth={2.2} />
                        <code style={inlineCode}>Tavily Search</code>
                    </div>
                    <div style={toolDesc}>
                        {t('platform.webSearch.searchDescription')}
                    </div>
                </li>
                <li>
                    <div style={toolName}>
                        <Globe size={11} strokeWidth={2.2} />
                        <code style={inlineCode}>SKILL.md</code>
                    </div>
                    <div style={toolDesc}>
                        {t('platform.webSearch.generationContext')}
                    </div>
                </li>
            </ul>
        </section>
    );
}

function DocsPanel({ t }: { t: Translate }) {
    const links = [
        { label: t('platform.webSearch.tavilyHome'), href: 'https://www.tavily.com/pricing' },
        { label: t('platform.webSearch.tavilyApiKey'), href: 'https://app.tavily.com/home' },
        { label: t('platform.webSearch.bestPractices'), href: 'https://docs.tavily.com/documentation/best-practices/best-practices-search' },
    ];
    return (
        <section style={panelCard}>
            <header style={panelHeader}>
                <BookOpen size={13} strokeWidth={2.2} style={{ color: 'var(--foreground-secondary)' }} />
                <span>{t('platform.webSearch.documentation')}</span>
            </header>
            <ul style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: 0, margin: 0, listStyle: 'none' }}>
                {links.map(l => (
                    <li key={l.label}>
                        <a href={l.href} target="_blank" rel="noopener noreferrer" style={docLink}>
                            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.label}</span>
                            <ExternalLink size={12} strokeWidth={2} style={{ color: 'var(--foreground-muted)', flexShrink: 0 }} />
                        </a>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function KvRow({
    label, value, mono, bold,
}: {
    label: string;
    value: string;
    mono?: boolean;
    bold?: boolean;
}) {
    return (
        <li style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '5px 0', borderBottom: '1px dashed var(--border)', minWidth: 0 }}>
            <span style={{ fontSize: 11.5, color: 'var(--foreground-muted)', flexShrink: 0 }}>{label}</span>
            <span style={{
                flex: 1,
                minWidth: 0,
                textAlign: 'right',
                fontSize: 12,
                color: 'var(--foreground)',
                fontWeight: bold ? 600 : 500,
                fontFamily: mono ? 'var(--font-mono)' : 'inherit',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
            }} title={value}>
                {value}
            </span>
        </li>
    );
}

function Field({ label, children, fieldId }: { label: string, children: React.ReactNode; fieldId?: string }) {
    return (
        <div>
            <div style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--foreground-secondary)', marginBottom: 6, letterSpacing: '0.01em' }}>{fieldId ? <label htmlFor={fieldId}>{label}</label> : label}</div>
            {children}
        </div>
    );
}

/* ====================== Styles (aligned with ModelConfigManager) ====================== */

const pageWrap: CSSProperties = {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '24px 28px 40px',
    width: '100%',
};

const pageInner: CSSProperties = {
    maxWidth: 1320,
    margin: '0 auto',
};

const introRow: CSSProperties = {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 24,
    marginBottom: 22,
};

const descText: CSSProperties = {
    margin: 0,
    fontSize: 13,
    lineHeight: 1.65,
    color: 'var(--foreground-secondary)',
    maxWidth: 720,
};

const mainCol: CSSProperties = {
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
};

const sideCol: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
    position: 'sticky',
    top: 0,
};

const sectionHeading: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '2px 2px 6px',
    borderBottom: '1px solid var(--border)',
};

const panelCard: CSSProperties = {
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: 12,
    padding: '14px 16px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
};

const panelHeader: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--foreground)',
    letterSpacing: '-0.005em',
    paddingBottom: 8,
    borderBottom: '1px solid var(--border)',
};

const panelKv: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    padding: 0,
    margin: 0,
    listStyle: 'none',
};

const docLink: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '7px 8px',
    fontSize: 12.5,
    color: 'var(--foreground-secondary)',
    textDecoration: 'none',
    borderRadius: 6,
    transition: 'background .1s',
};

const editCard: CSSProperties = {
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: 12,
    padding: '22px 26px',
};

const inputStyle: CSSProperties = {
    width: '100%',
    padding: '8px 10px',
    background: 'var(--input-bg)',
    border: '1px solid var(--input-border)',
    borderRadius: 7,
    color: 'var(--foreground)',
    fontSize: 12.5,
    outline: 'none',
};

const primaryBtn: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '7px 14px',
    background: 'var(--primary)',
    color: 'var(--primary-foreground)',
    border: 'none',
    borderRadius: 8,
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
    transition: 'background .12s ease',
    lineHeight: 1.4,
    flexShrink: 0,
};

const primaryBtnDisabled: CSSProperties = {
    ...primaryBtn,
    opacity: 0.6,
    cursor: 'not-allowed',
};

const hintBox: CSSProperties = {
    marginTop: 4,
    padding: '14px 18px',
    border: '1px dashed var(--border-dark)',
    borderRadius: 10,
    background: 'var(--background-secondary)',
    display: 'flex',
    alignItems: 'center',
    gap: 12,
};

const hintIcon: CSSProperties = {
    width: 30,
    height: 30,
    borderRadius: 8,
    background: 'var(--primary-subtle)',
    color: 'var(--primary)',
    display: 'grid',
    placeItems: 'center',
    flexShrink: 0,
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

const linkStyle: CSSProperties = {
    color: 'var(--primary)',
    textDecoration: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
};

const inlineCode: CSSProperties = {
    background: 'var(--background-secondary)',
    padding: '1px 6px',
    borderRadius: 4,
    fontFamily: 'var(--font-mono, ui-monospace, monospace)',
    fontSize: 11.5,
    color: 'var(--foreground)',
    border: '1px solid var(--border)',
};

const toolName: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    color: 'var(--foreground-secondary)',
    marginBottom: 3,
};

const toolDesc: CSSProperties = {
    fontSize: 11.5,
    color: 'var(--foreground-muted)',
    lineHeight: 1.55,
    paddingLeft: 17,
};

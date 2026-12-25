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

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import { createModelConfigClient, type ModelPrice, type ModelPricing } from '@/lib/api/modules/foundation/model-config/model-config';
import { errorMessage } from '@/lib/shared/errors/api-request';

const api = createModelConfigClient();
interface EditRow { id: number; key: string; input: string; output: string; cacheRead: string; cacheCreation: string; ctx: string }

const emptyRow: Omit<EditRow, 'id' | 'key'> = { input: '', output: '', cacheRead: '', cacheCreation: '', ctx: '' };

const toText = (value: number | null) => value == null ? '' : String(value);

function toEdit(row: ModelPrice, id: number): EditRow {
    return {
        id, key: row.key, input: toText(row.inputTokenPrice), output: toText(row.outputTokenPrice),
        cacheRead: toText(row.cacheReadInputTokenPrice), cacheCreation: toText(row.cacheCreationInputTokenPrice),
        ctx: toText(row.contextWindow),
    };
}

function numeric(raw: string): number | null {
    if (!raw.trim()) return null;
    return Number(raw);
}

export function ModelPricingManager() {
    const { t } = useI18n();
    const [data, setData] = useState<ModelPricing>();
    const [rows, setRows] = useState<EditRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<unknown>();
    const [saved, setSaved] = useState(false);
    const [showBuiltin, setShowBuiltin] = useState(false);
    const nextId = useRef(0);

    function loadData(pricing: ModelPricing) {
        setData(pricing);
        setRows(pricing.custom.map((row, index) => toEdit(row, index)));
        nextId.current = pricing.custom.length;
    }

    useEffect(() => {
        const controller = new AbortController();
        api.getPricing(controller.signal).then(pricing => {
            if (!controller.signal.aborted) loadData(pricing);
        }, failure => {
            if (!controller.signal.aborted) setError(failure);
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });
        return () => controller.abort();
    }, []);

    const isAdmin = data?.isAdmin === true;
    const patch = (id: number, change: Partial<EditRow>) => setRows(old => old.map(row => row.id === id ? { ...row, ...change } : row));
    const remove = (id: number) => setRows(old => old.filter(row => row.id !== id));
    const add = (key = '') => {
        const id = nextId.current++;
        setRows(old => key && old.some(row => row.key.trim().toLowerCase() === key.toLowerCase())
            ? old : [...old, { id, key, ...emptyRow }]);
    };

    async function save() {
        if (!isAdmin || saving) return;
        setSaved(false);
        setError(undefined);
        const filledRows = rows.filter(({ key, input, output, cacheRead, cacheCreation, ctx }) =>
            [key, input, output, cacheRead, cacheCreation, ctx].some(value => value.trim()),
        );
        const custom = filledRows.map(row => ({
            key: row.key.trim(),
            inputTokenPrice: numeric(row.input),
            outputTokenPrice: numeric(row.output),
            cacheReadInputTokenPrice: numeric(row.cacheRead),
            cacheCreationInputTokenPrice: numeric(row.cacheCreation),
            contextWindow: numeric(row.ctx),
        }));
        const keys = custom.map(row => row.key.toLowerCase());
        if (keys.some(key => !key || key.startsWith('_')) || new Set(keys).size !== keys.length) {
            setError(new Error(t('platform.modelPricingEditor.modelMatchingRulesMustBeUniqueAndNonempty')));
            return;
        }
        const validOptional = (value: number | null) => value === null || Number.isFinite(value) && value >= 0;
        const normalized: ModelPrice[] = [];
        for (const { inputTokenPrice, outputTokenPrice, ...row } of custom) {
            if (inputTokenPrice === null || outputTokenPrice === null ||
                !validOptional(inputTokenPrice) || !validOptional(outputTokenPrice) ||
                !validOptional(row.cacheReadInputTokenPrice) || !validOptional(row.cacheCreationInputTokenPrice) ||
                (row.contextWindow !== null && (!Number.isSafeInteger(row.contextWindow) || row.contextWindow < 1))) {
                setError(new Error(t('platform.pricing.invalidValues')));
                return;
            }
            normalized.push({ ...row, inputTokenPrice, outputTokenPrice });
        }
        setSaving(true);
        try {
            await api.updatePricing(normalized);
            loadData(await api.getPricing());
            setSaved(true);
        } catch (failure) {
            setError(failure);
        } finally {
            setSaving(false);
        }
    }

    const columns = [t('platform.modelConfiguration.modelMatchingRule'), t('platform.modelConfiguration.input'), t('platform.modelConfiguration.output'), t('platform.modelConfiguration.cacheRead'), t('platform.modelConfiguration.cacheWrite'), t('platform.modelConfiguration.contextWindowTokens')];
    const missing = (data?.observed || []).filter((o) => !o.hasPricing);

    return (
        <div style={{ padding: '0 28px 32px', width: '100%' }}>
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
        <section style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 12 }}>
            <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--foreground)' }}>{t('platform.modelConfiguration.modelPricing')}</span>
                <span style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>{t('platform.pricing.units', { currency: data?.currency ?? 'USD' })}</span>
                <span style={{ flex: 1 }} />
                {data && (isAdmin
                    ? <span style={{ fontSize: 10.5, color: 'var(--success)', border: '1px solid var(--success-subtle-border)', background: 'var(--success-subtle)', borderRadius: 6, padding: '2px 8px' }}>{t('platform.pricing.admin')}</span>
                    : <span style={{ fontSize: 10.5, color: 'var(--foreground-muted)', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px' }}>{t('platform.pricing.readOnly')}</span>)}
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>
                {loading && <div style={{ color: 'var(--foreground-muted)', fontSize: 13 }}>{t('platform.modelConfiguration.loadingPricing')}</div>}
                {error !== undefined && <div role="alert" style={{ fontSize: 12, color: 'var(--error)' }}>{errorMessage(error)}</div>}
                {saved && <div role="status" style={{ fontSize: 12, color: 'var(--success)' }}>{t('platform.modelConfiguration.customPricingSaved')}</div>}

                {data && !isAdmin && (
                    <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)', background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', lineHeight: 1.6 }}>
                        {t('platform.pricing.readOnlyHelp')}
                    </div>
                )}

                {/* 链路里缺价的模型 */}
                {!loading && missing.length > 0 && (
                    <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--warning)', marginBottom: 8 }}>{t('platform.pricing.missingPrices', { count: missing.length })}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                            {missing.map((o) => (
                                <span key={o.model} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, border: '1px solid var(--warning-subtle-border)', background: 'var(--warning-subtle)', color: 'var(--foreground-secondary)', borderRadius: 7, padding: '3px 8px', fontFamily: 'var(--font-mono, monospace)' }}>
                                    {o.model}
                                    {isAdmin && <button type="button" disabled={saving} onClick={() => add(o.model)} style={{ border: 'none', background: 'var(--primary)', color: 'var(--primary-foreground)', borderRadius: 5, fontSize: 10.5, padding: '1px 7px', cursor: 'pointer' }}>{t('platform.modelConfiguration.addPricing')}</button>}
                                </span>
                            ))}
                        </div>
                    </div>
                )}

                {/* 自定义单价表 */}
                {data && (
                    <div className="relative overflow-x-auto">
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                            <thead>
                                <tr>
                                    {columns.map((h, i) => (
                                        <th key={i} style={{ textAlign: i === 0 ? 'left' : 'right', padding: '7px 10px', color: 'var(--foreground-muted)', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{h}</th>
                                    ))}
                                    <th scope="col" className="border-b border-border"><span className="sr-only">{t('dashboard.table.actions')}</span></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((r) => (
                                    <tr key={r.id}>
                                        <Cell><Inp label={columns[0]} v={r.key} on={(x) => patch(r.id, { key: x })} admin={isAdmin} disabled={saving} w={200} mono placeholder="GLM-5" /></Cell>
                                        <Cell right><Inp label={columns[1]} v={r.input} on={(x) => patch(r.id, { input: x })} admin={isAdmin} disabled={saving} w={80} num /></Cell>
                                        <Cell right><Inp label={columns[2]} v={r.output} on={(x) => patch(r.id, { output: x })} admin={isAdmin} disabled={saving} w={80} num /></Cell>
                                        <Cell right><Inp label={columns[3]} v={r.cacheRead} on={(x) => patch(r.id, { cacheRead: x })} admin={isAdmin} disabled={saving} w={80} num placeholder="—" /></Cell>
                                        <Cell right><Inp label={columns[4]} v={r.cacheCreation} on={(x) => patch(r.id, { cacheCreation: x })} admin={isAdmin} disabled={saving} w={80} num placeholder="—" /></Cell>
                                        <Cell right><Inp label={columns[5]} v={r.ctx} on={(x) => patch(r.id, { ctx: x })} admin={isAdmin} disabled={saving} w={90} num placeholder="—" /></Cell>
                                        <Cell right>{isAdmin && <button type="button" disabled={saving} onClick={() => remove(r.id)} style={{ border: 'none', background: 'transparent', color: 'var(--error)', cursor: 'pointer', fontSize: 12 }}>{t('common.delete')}</button>}</Cell>
                                    </tr>
                                ))}
                                {rows.length === 0 && (
                                    <tr><td colSpan={7} style={{ padding: 18, textAlign: 'center', color: 'var(--foreground-muted)' }}>{t('platform.pricing.noCustomPrices')}</td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                )}

                {isAdmin && !loading && (
                    <div style={{ display: 'flex', gap: 10 }}>
                        <button type="button" disabled={saving} onClick={() => add()} style={btnGhost}>{t('platform.pricing.addModel')}</button>
                        <span style={{ flex: 1 }} />
                        <button type="button" onClick={() => void save()} disabled={saving} style={{ ...btnPrimary, opacity: saving ? 0.6 : 1 }}>{t(saving ? 'platform.registeredModelEditor.saving' : 'common.save')}</button>
                    </div>
                )}

                {/* 内置价(只读参考) */}
                {data && (
                    <div>
                        <button type="button" aria-expanded={showBuiltin} onClick={() => setShowBuiltin(value => !value)} style={{ border: 'none', background: 'transparent', color: 'var(--primary)', cursor: 'pointer', fontSize: 11.5, padding: 0 }}>
                            {showBuiltin ? '▾' : '▸'} {t('platform.pricing.builtin', { count: data.builtin.length })}
                        </button>
                        {showBuiltin && (
                            <div style={{ overflowX: 'auto', marginTop: 8 }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                                    <thead><tr>{columns.map((h, i) => (
                                        <th key={i} style={{ textAlign: i === 0 ? 'left' : 'right', padding: '6px 10px', color: 'var(--foreground-muted)', fontWeight: 600, borderBottom: '1px solid var(--border)' }}>{h}</th>
                                    ))}</tr></thead>
                                    <tbody>
                                        {data.builtin.map((b) => (
                                            <tr key={b.key} style={{ color: 'var(--foreground-secondary)' }}>
                                                <td style={{ padding: '6px 10px', fontFamily: 'var(--font-mono, monospace)' }}>{b.key}</td>
                                                <td style={tdR}>{b.inputTokenPrice}</td><td style={tdR}>{b.outputTokenPrice}</td>
                                                <td style={tdR}>{b.cacheReadInputTokenPrice ?? '—'}</td><td style={tdR}>{b.cacheCreationInputTokenPrice ?? '—'}</td>
                                                <td style={tdR}>{b.contextWindow ?? '—'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </section>
        </div>
        </div>
    );
}

function Cell({ children, right }: { children: ReactNode; right?: boolean }) {
    return <td style={{ padding: '5px 10px', borderBottom: '1px solid var(--border)', textAlign: right ? 'right' : 'left' }}>{children}</td>;
}
function Inp({ v, on, admin, w, num, mono, placeholder, disabled, label }: { v: string; on: (x: string) => void; admin: boolean; w: number; num?: boolean; mono?: boolean; placeholder?: string; disabled: boolean; label: string }) {
    if (!admin) return <span style={{ fontFamily: mono || num ? 'var(--font-mono, monospace)' : undefined, color: v ? 'var(--foreground)' : 'var(--foreground-muted)' }}>{v || placeholder || '—'}</span>;
    return (
        <input aria-label={label} disabled={disabled} value={v} onChange={(e) => on(e.target.value)} placeholder={placeholder} inputMode={num ? 'decimal' : 'text'}
            style={{ width: w, maxWidth: '100%', padding: '4px 7px', fontSize: 12, textAlign: num ? 'right' : 'left', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--background)', color: 'var(--foreground)', fontFamily: mono || num ? 'var(--font-mono, monospace)' : undefined }} />
    );
}
const tdR: CSSProperties = { padding: '6px 10px', textAlign: 'right', fontFamily: 'var(--font-mono, monospace)' };
const btnPrimary: CSSProperties = { border: 'none', background: 'var(--primary)', color: 'var(--primary-foreground, #fff)', borderRadius: 8, fontSize: 12.5, fontWeight: 600, padding: '7px 18px', cursor: 'pointer' };
const btnGhost: CSSProperties = { border: '1px solid var(--border)', background: 'var(--card-bg)', color: 'var(--foreground-secondary)', borderRadius: 8, fontSize: 12.5, padding: '7px 14px', cursor: 'pointer' };

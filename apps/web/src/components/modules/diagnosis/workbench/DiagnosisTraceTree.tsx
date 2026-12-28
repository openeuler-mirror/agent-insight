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

import { useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Loader2, X } from 'lucide-react';
import type { TreeTraceNode } from '@/lib/modules/diagnosis/trace-tree';
import { SPAN_KIND_CLASSES } from '@/lib/modules/diagnosis/trace-display/palette';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';
type TraceBadge = { color: string; bg: string } & ({ label: string } | { labelKey: string });
export const traceKindBadge: Readonly<Record<string, TraceBadge>> = {
  llm: { label: 'LLM', color: '#7c3aed', bg: 'rgba(124,58,237,0.10)' },
  tool: { label: 'TOOL', color: '#2563eb', bg: 'rgba(37,99,235,0.10)' },
  skill: { label: 'SKILL', color: '#15a572', bg: 'rgba(21,165,114,0.10)' },
  agent: { labelKey: 'common.agent', color: 'var(--primary)', bg: 'rgba(99,86,230,0.10)' },
  task: { label: 'TASK', color: '#0891b2', bg: 'rgba(8,145,178,0.10)' },
  flow: { label: 'FLOW', color: '#d97706', bg: 'rgba(217,119,6,0.10)' },
  system: { label: 'SYS', color: 'var(--foreground-secondary)', bg: 'var(--background-secondary)' },
};



export type TraceTreeFrame = {
    label: string;
    border: string;
    status?: TreeTraceNode['status'];
    signals?: readonly { id: string; label: string }[];
};

export function DiagnosisTraceTree({ roots, locale, loading, collapsedNodes, onToggleCollapse, onNodeClick,
    highlightNodeId, traceNodeEls, traceSearch = '', scrollable = true, frames }: {
    roots: TreeTraceNode[];
    locale: string;
    loading?: boolean;
    collapsedNodes: Set<string>;
    onToggleCollapse: (id: string) => void;
    onNodeClick: (node: TreeTraceNode) => void;
    highlightNodeId: string | null;
    traceNodeEls: MutableRefObject<Map<string, HTMLDivElement>>;
    traceSearch?: string;
    scrollable?: boolean;
    frames?: ReadonlyMap<string, TraceTreeFrame>;
}) {
  const ui = useDiagnosisText();
    return (
        <div style={{ flex: 1, overflowY: scrollable ? 'auto' : undefined, padding: '4px 4px 24px', minHeight: 0 }}>
            {loading && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--foreground-secondary)', fontSize: 11.5, padding: '12px 8px' }}>
                    <Loader2 size={13} className="animate-spin" />
                    {ui.label(locale === 'zh' ? ui("diagnosis.workbench.582372c16d") : 'Loading trace...')}
                </div>
            )}
            {roots.map((node, idx) => (
                <TreeNodeRow key={node.id} node={node} ancestors={[]} isLast={idx === roots.length - 1}
                    collapsedNodes={collapsedNodes} onToggleCollapse={onToggleCollapse} onNodeClick={onNodeClick}
                    highlightNodeId={highlightNodeId} traceNodeEls={traceNodeEls} traceSearch={traceSearch} locale={locale} frames={frames} />
            ))}
        </div>
    );
}

export function fmtTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
}

function parseTokensFromMeta(meta: string): { req?: number; out?: number } {
    const reqM = meta.match(/req\s+([\d,]+)\s*tok/i);
    const outM = meta.match(/out\s+([\d,]+)\s*tok/i);
    return {
        req: reqM ? parseInt(reqM[1].replace(/,/g, ''), 10) : undefined,
        out: outM ? parseInt(outM[1].replace(/,/g, ''), 10) : undefined,
    };
}

function fmtDuration(ms: number): string {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
    const m = Math.floor(ms / 60_000);
    const s = Math.round((ms % 60_000) / 1000);
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

/* ── Node detail modal ── */
export function NodeDetailModal({ node, onClose, locale }: { node: TreeTraceNode; onClose: () => void; locale: string }) {
  const ui = useDiagnosisText();
    const badge = traceKindBadge[node.kind || ''];
    const badgeClass = SPAN_KIND_CLASSES[node.kind || '']?.chip;
    const statusColor = node.status === 'error' ? 'var(--error,#dc2626)'
        : node.status === 'ok' ? 'var(--success,#15a572)'
        : node.status === 'running' ? 'var(--primary,#6356e6)'
        : 'var(--foreground-secondary,#9da1ac)';
    const statusLabel = node.status === 'error' ? (locale === 'zh' ? ui("diagnosis.workbench.b859c7be75") : 'Error')
        : node.status === 'ok' ? (locale === 'zh' ? ui("diagnosis.workbench.51991a5d11") : 'OK')
        : node.status === 'skipped' ? (locale === 'zh' ? ui("diagnosis.workbench.373c54c119") : 'Skipped')
        : (locale === 'zh' ? ui("diagnosis.workbench.5942497005") : 'Running');
    const tokens = parseTokensFromMeta(node.meta || '');
    const totalTok = (tokens.req || 0) + (tokens.out || 0);

    return createPortal(
        <div
            style={{ position: 'fixed', inset: 0, zIndex: 900, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={onClose}
        >
            {/* Backdrop */}
            <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.32)', backdropFilter: 'blur(2px)' }} />
            {/* Panel */}
            <div
                style={{
                    position: 'relative', zIndex: 1, width: 540, maxWidth: 'calc(100vw - 40px)',
                    maxHeight: 'calc(100vh - 80px)', overflow: 'auto',
                    background: 'var(--card-bg,#fff)', borderRadius: 14,
                    boxShadow: '0 20px 60px rgba(0,0,0,0.22)', border: '1px solid var(--border)',
                    padding: '20px 22px',
                }}
                onClick={e => e.stopPropagation()}
            >
                {/* Header */}
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 14 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                            {badge && (
                                <span className={badgeClass} style={{ fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: badgeClass ? undefined : badge.bg, color: badgeClass ? undefined : badge.color, letterSpacing: '0.04em' }}>
                                    {'labelKey' in badge ? ui(badge.labelKey) : ui.label(badge.label)}
                                </span>
                            )}
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 600, color: statusColor, padding: '2px 7px', borderRadius: 99, background: `color-mix(in srgb, ${statusColor} 12%, transparent)` }}>
                                <span style={{ width: 6, height: 6, borderRadius: '50%', background: statusColor, display: 'inline-block' }} />
                                {ui.label(statusLabel)}
                            </span>
                            {node.faultRefs && node.faultRefs.length > 0 && (
                                <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 99, background: 'var(--error,#dc2626)', color: '#fff' }}>
                                    ⚠ #{ui.label(node.faultRefs.join(', #'))}
                                </span>
                            )}
                        </div>
                        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--foreground)', lineHeight: 1.3 }}>{ui.label(node.name)}</div>
                        <div style={{ fontSize: 11, color: 'var(--foreground-secondary)', marginTop: 3, fontFamily: 'var(--font-mono)' }}>{ui.label(node.id)}</div>
                    </div>
                    <button
                        onClick={onClose}
                        style={{ background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 6, width: 28, height: 28, display: 'grid', placeItems: 'center', cursor: 'pointer', color: 'var(--foreground-secondary)', flexShrink: 0 }}
                    >
                        <X size={14} />
                    </button>
                </div>

                {/* Stats row */}
                <div style={{ display: 'flex', gap: 0, marginBottom: 16, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--background-secondary)' }}>
                    {node.durationMs != null && (
                        <div style={{ flex: 1, padding: '8px 12px', borderRight: '1px solid var(--border)' }}>
                            <div style={{ fontSize: 10, color: 'var(--foreground-secondary)', marginBottom: 2, fontWeight: 600, letterSpacing: '0.05em' }}>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.a9704e1997") : 'DURATION')}</div>
                            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', fontFamily: 'var(--font-mono)' }}>{ui.label(fmtDuration(node.durationMs))}</div>
                        </div>
                    )}
                    {totalTok > 0 && (
                        <div style={{ flex: 1, padding: '8px 12px', borderRight: node.time ? '1px solid var(--border)' : undefined }}>
                            <div style={{ fontSize: 10, color: 'var(--foreground-secondary)', marginBottom: 2, fontWeight: 600, letterSpacing: '0.05em' }}>TOKENS</div>
                            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', fontFamily: 'var(--font-mono)' }}>{ui.label(fmtTokens(totalTok))}</div>
                        </div>
                    )}
                    {tokens.req != null && tokens.req > 0 && (
                        <div style={{ flex: 1, padding: '8px 12px', borderRight: tokens.out ? '1px solid var(--border)' : undefined }}>
                            <div style={{ fontSize: 10, color: 'var(--foreground-secondary)', marginBottom: 2, fontWeight: 600, letterSpacing: '0.05em' }}>IN</div>
                            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', fontFamily: 'var(--font-mono)' }}>{ui.label(fmtTokens(tokens.req))}</div>
                        </div>
                    )}
                    {tokens.out != null && tokens.out > 0 && (
                        <div style={{ flex: 1, padding: '8px 12px' }}>
                            <div style={{ fontSize: 10, color: 'var(--foreground-secondary)', marginBottom: 2, fontWeight: 600, letterSpacing: '0.05em' }}>OUT</div>
                            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', fontFamily: 'var(--font-mono)' }}>{ui.label(fmtTokens(tokens.out))}</div>
                        </div>
                    )}
                    {node.time && node.durationMs == null && (
                        <div style={{ flex: 1, padding: '8px 12px' }}>
                            <div style={{ fontSize: 10, color: 'var(--foreground-secondary)', marginBottom: 2, fontWeight: 600, letterSpacing: '0.05em' }}>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.850ce2d8de") : 'OFFSET')}</div>
                            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', fontFamily: 'var(--font-mono)' }}>{ui.label(node.time)}</div>
                        </div>
                    )}
                </div>

                {/* Error detail */}
                {node.status === 'error' && node.detail && (
                    <div style={{ marginBottom: 14, padding: '10px 12px', borderRadius: 8, background: 'var(--error-subtle,rgba(220,38,38,0.06))', border: '1px solid var(--error-subtle-border,rgba(220,38,38,0.2))' }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--error)', marginBottom: 5, letterSpacing: '0.05em' }}>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.287435e231") : 'FAULT DETAIL')}</div>
                        <div style={{ fontSize: 12, color: 'var(--error)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{ui.label(node.detail)}</div>
                    </div>
                )}

                {/* Match reason */}
                {node.matchReason && (
                    <div style={{ marginBottom: 14, padding: '8px 12px', borderRadius: 8, background: 'rgba(217,119,6,0.06)', border: '1px solid rgba(217,119,6,0.2)' }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: '#d97706', marginBottom: 4, letterSpacing: '0.05em' }}>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.a3b1825d88") : 'MATCH REASON')}</div>
                        <div style={{ fontSize: 12, color: 'var(--foreground)', lineHeight: 1.5 }}>{ui.label(node.matchReason)}</div>
                    </div>
                )}

                {/* Meta */}
                {node.meta && (
                    <div style={{ marginBottom: 14 }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-secondary)', marginBottom: 6, letterSpacing: '0.05em' }}>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.b25947f142") : 'METADATA')}</div>
                        <div style={{ fontSize: 12, color: 'var(--foreground-secondary,#4b5563)', lineHeight: 1.6, padding: '8px 10px', background: 'var(--background-secondary)', borderRadius: 6, fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{ui.label(node.meta)}</div>
                    </div>
                )}

                {/* Input */}
                {node.rawInput && node.rawInput.length > 0 && (
                    <div style={{ marginBottom: 14 }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-secondary)', marginBottom: 6, letterSpacing: '0.05em' }}>INPUT</div>
                        <div style={{ fontSize: 11.5, color: 'var(--foreground-secondary)', lineHeight: 1.6, padding: '8px 10px', background: 'var(--background-secondary)', borderRadius: 6, maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                            {ui.label(node.rawInput)}
                        </div>
                    </div>
                )}

                {/* Output */}
                {node.rawOutput && node.rawOutput.length > 0 && (
                    <div>
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-secondary)', marginBottom: 6, letterSpacing: '0.05em' }}>OUTPUT</div>
                        <div style={{ fontSize: 11.5, color: 'var(--foreground-secondary)', lineHeight: 1.6, padding: '8px 10px', background: 'var(--background-secondary)', borderRadius: 6, maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                            {ui.label(node.rawOutput)}
                        </div>
                    </div>
                )}
            </div>
        </div>,
        document.body,
    );
}

/* ── Recursive tree node row ── */
const TREE_INDENT = 14;
const GUIDE_LEFT  = 4;

function TreeNodeRow({
    node, ancestors, isLast,
    collapsedNodes, onToggleCollapse, onNodeClick,
    highlightNodeId, traceNodeEls, traceSearch, locale, frames,
}: {
    node: TreeTraceNode;
    ancestors: boolean[];
    isLast: boolean;
    collapsedNodes: Set<string>;
    onToggleCollapse: (id: string) => void;
    onNodeClick: (n: TreeTraceNode) => void;
    highlightNodeId: string | null;
    traceNodeEls: MutableRefObject<Map<string, HTMLDivElement>>;
    traceSearch: string;
    locale: string;
    frames?: ReadonlyMap<string, TraceTreeFrame>;
}) {
  const ui = useDiagnosisText();
    const [hovered, setHovered] = useState(false);
    const isCollapsed = collapsedNodes.has(node.id);
    const hasChildren = node.children.length > 0;
    const isHighlighted = node.id === highlightNodeId;
    const depth = node.depth ?? 0;
    const frame = frames?.get(node.id);
    const status = frame?.status ?? node.status;

    const matchesSearch = !traceSearch || node.name.toLowerCase().includes(traceSearch) || (node.meta || '').toLowerCase().includes(traceSearch);
    const hasMatchingDescendant = (n: TreeTraceNode): boolean =>
        n.children.some(c => c.name.toLowerCase().includes(traceSearch) || (c.meta || '').toLowerCase().includes(traceSearch) || hasMatchingDescendant(c));
    if (traceSearch && !matchesSearch && !hasMatchingDescendant(node)) return null;

    const statusColor = status === 'error' ? 'var(--error,#dc2626)'
        : status === 'ok' ? 'var(--success,#15a572)'
        : status === 'running' ? 'var(--primary,#6356e6)'
        : 'var(--foreground-secondary,#9da1ac)';
    const statusGlow = status === 'error' ? 'rgba(220,38,38,0.18)'
        : status === 'ok' ? 'rgba(21,165,114,0.18)'
        : status === 'running' ? 'rgba(99,86,230,0.18)'
        : 'transparent';
    const badge = traceKindBadge[node.kind || ''];
    const badgeClass = SPAN_KIND_CLASSES[node.kind || '']?.chip;

    const tokens = parseTokensFromMeta(node.meta || '');
    const totalTok = (tokens.req || 0) + (tokens.out || 0);

    // For nodes whose name is a generic type phrase, derive a better label from meta.
    // e.g. "LLM 模型调用 DeepSeek" → "LLM DeepSeek"
    const GENERIC_NAMES = [ui("diagnosis.workbench.bdcf7f46dc"), 'Model call', ui("diagnosis.workbench.3d4d1075e7"), 'Tool call', ui("diagnosis.workbench.e7a2e178ce"), 'Subtask execution',
        ui("diagnosis.workbench.6526c9cd03"), ui("diagnosis.workbench.fb192ee5e4"), 'Run skill', ui("diagnosis.workbench.39af8be9b6"), 'Controller routing', ui("diagnosis.workbench.a10aaeeadd"), 'User input'];
    const isGeneric = badge != null && GENERIC_NAMES.some(g => node.name === g);

    const metaSegs = (node.meta || '').split(/\s*·\s*/);
    const firstSeg = metaSegs[0]?.trim() ?? '';
    // Only use firstSeg as label if it's a name-like string (not a token count / pure number)
    const primaryMeta = firstSeg && !/^(req|out)\s|\d{4,}/.test(firstSeg)
        ? (firstSeg.length > 32 ? `${firstSeg.slice(0, 32)}…` : firstSeg)
        : '';

    const displayLabel = isGeneric && primaryMeta ? primaryMeta : node.name;

    // Inline meta: when primaryMeta is used as the label, show the remaining segments (minus tokens)
    const metaShort = (() => {
        const segsToUse = isGeneric && primaryMeta ? metaSegs.slice(1) : metaSegs;
        const joined = segsToUse.join(' · ')
            .replace(/\breq\s+[\d,]+\s*tok\b/gi, '')
            .replace(/\bout\s+[\d,]+\s*tok\b/gi, '')
            .replace(/\s*·\s*·\s*/g, ' · ')
            .replace(/^\s*·\s*|\s*·\s*$/g, '')
            .trim();
        return joined.length > 40 ? `${joined.slice(0, 40)}…` : joined;
    })();

    return (
        <div>
            <div
                ref={el => { if (el) traceNodeEls.current.set(node.id, el); else traceNodeEls.current.delete(node.id); }}
                style={{ position: 'relative' }}
                onMouseEnter={() => setHovered(true)}
                onMouseLeave={() => setHovered(false)}
            >
                {/* Ancestor guide lines */}
                {ancestors.map((hasMore, i) =>
                    hasMore ? (
                        <div key={i} style={{ position: 'absolute', left: i * TREE_INDENT + GUIDE_LEFT + 4, top: 0, bottom: 0, width: 1, background: 'var(--border)', pointerEvents: 'none' }} />
                    ) : null
                )}
                {/* Connector from direct parent */}
                {depth > 0 && <>
                    <div style={{ position: 'absolute', left: (depth - 1) * TREE_INDENT + GUIDE_LEFT + 4, top: 0, height: isLast ? '50%' : '100%', width: 1, background: 'var(--border)', pointerEvents: 'none' }} />
                    <div style={{ position: 'absolute', left: (depth - 1) * TREE_INDENT + GUIDE_LEFT + 4, top: '50%', width: TREE_INDENT - GUIDE_LEFT - 2, height: 1, background: 'var(--border)', pointerEvents: 'none', marginTop: -0.5 }} />
                </>}

                {/* Row card */}
                <div
                    className={frame ? 'border ' + frame.border : undefined}
                    title={ui.label(frame?.label)}
                    data-trace-frame={frame?.label}
                    style={{
                        margin: '1px 4px', borderRadius: 6,
                        background: isHighlighted ? 'rgba(99,86,230,0.08)' : hovered ? 'var(--background-secondary)' : 'transparent',
                        border: frame ? undefined : `1px solid ${isHighlighted ? 'rgba(99,86,230,0.28)' : !frames && node.status === 'error' ? 'rgba(220,38,38,0.18)' : 'transparent'}`,
                        transition: 'background 0.12s, border-color 0.12s',
                        cursor: 'pointer',
                        overflow: 'hidden',
                    }}
                    onClick={() => { onNodeClick(node); }}
                >
                    {/* Single compact row */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, paddingLeft: depth * TREE_INDENT + 4, paddingRight: 8, paddingTop: 4, paddingBottom: 4 }}>
                        {/* Chevron */}
                        <div
                            style={{ width: 14, height: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--foreground-secondary)', flexShrink: 0 }}
                            role={hasChildren ? 'button' : undefined}
                            tabIndex={hasChildren ? 0 : undefined}
                            aria-expanded={hasChildren ? !isCollapsed : undefined}
                            aria-label={ui.label(hasChildren ? (isCollapsed ? (locale === 'zh' ? ui("diagnosis.workbench.b0e24833f7") : 'Expand') : (locale === 'zh' ? ui("diagnosis.workbench.5d5815647c") : 'Collapse')) : undefined)}
                            onClick={e => { e.stopPropagation(); if (hasChildren) onToggleCollapse(node.id); }}
                            onKeyDown={e => {
                                if (!hasChildren || (e.key !== 'Enter' && e.key !== ' ')) return;
                                e.preventDefault();
                                e.stopPropagation();
                                onToggleCollapse(node.id);
                            }}
                        >
                            {hasChildren ? (isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />) : null}
                        </div>
                        {/* Status dot */}
                        <div style={{ width: 7, height: 7, borderRadius: '50%', background: statusColor, boxShadow: `0 0 0 2px ${statusGlow}`, flexShrink: 0 }} />
                        <span
                            title={ui.label(locale === 'zh' ? ui("diagnosis.workbench.8da00a406f",{value0:(node.step)}) : `Trace node #${node.step}`)}
                            style={{
                                width: 34,
                                flexShrink: 0,
                                textAlign: 'right',
                                fontFamily: 'var(--font-mono)',
                                fontSize: 9.5,
                                fontWeight: 700,
                                fontVariantNumeric: 'tabular-nums',
                                color: isHighlighted ? 'var(--primary)' : 'var(--foreground-secondary)',
                            }}
                        >
                            #{ui.label(node.step)}
                        </span>
                        {/* Type badge */}
                        {badge && (
                            <span className={badgeClass} style={{ fontFamily: 'var(--font-mono)', fontSize: 9, fontWeight: 700, padding: '1px 4px', borderRadius: 3, background: badgeClass ? undefined : badge.bg, color: badgeClass ? undefined : badge.color, flexShrink: 0, letterSpacing: '0.02em' }}>
                                {'labelKey' in badge ? ui(badge.labelKey) : ui.label(badge.label)}
                            </span>
                        )}
                        {/* Label + inline meta */}
                        <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                            <span style={{ fontSize: 11.5, fontWeight: isHighlighted ? 600 : 500, color: status === 'error' ? 'var(--error)' : 'var(--foreground)' }}>
                                {ui.label(displayLabel)}
                            </span>
                            {metaShort && (
                                <span style={{ fontSize: 10, color: 'var(--foreground-secondary)', fontFamily: 'var(--font-mono)', marginLeft: 5 }}>
                                    {ui.label(metaShort)}
                                </span>
                            )}
                        </div>
                        {frame?.signals?.length ? <div className="flex max-w-[50%] flex-wrap items-center justify-end gap-1">
                            {frame.signals.map(signal => (
                                <span key={signal.id} title={ui.label(signal.id)}
                                    className="max-w-full rounded-sm border border-warning-border bg-warning-subtle px-1.5 py-px text-[10px] leading-3 text-[var(--tag-amber-fg)] [overflow-wrap:anywhere]">
                                    {ui.label(signal.label)}
                                </span>
                            ))}
                        </div> : null}
                        {/* Fault warn */}
                        {node.faultRefs && node.faultRefs.length > 0 && (
                            <span style={{ fontSize: 11, color: 'var(--warning,#d97706)', flexShrink: 0 }} title={ui.label(node.tag || '')}>⚠</span>
                        )}
                        {/* Token count */}
                        {totalTok > 0 && (
                            <span style={{ fontSize: 9.5, color: 'var(--foreground-secondary)', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>{ui.label(fmtTokens(totalTok))}</span>
                        )}
                        {/* Duration */}
                        {node.durationMs != null ? (
                            <span style={{ fontSize: 9.5, color: 'var(--foreground-secondary)', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>{ui.label(fmtDuration(node.durationMs))}</span>
                        ) : node.time ? (
                            <span style={{ fontSize: 9.5, color: 'var(--foreground-secondary)', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>{ui.label(node.time)}</span>
                        ) : null}
                    </div>
                </div>
            </div>

            {/* Children */}
            {!isCollapsed && hasChildren && node.children.map((child, idx) => (
                <TreeNodeRow
                    key={child.id}
                    node={child}
                    ancestors={[...ancestors, !isLast]}
                    isLast={idx === node.children.length - 1}
                    collapsedNodes={collapsedNodes}
                    onToggleCollapse={onToggleCollapse}
                    onNodeClick={onNodeClick}
                    highlightNodeId={highlightNodeId}
                    traceNodeEls={traceNodeEls}
                    traceSearch={traceSearch}
                    locale={locale}
                    frames={frames}
                />
            ))}
        </div>
    );
}

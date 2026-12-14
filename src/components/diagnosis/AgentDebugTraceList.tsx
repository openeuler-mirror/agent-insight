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

import type { ReactNode } from 'react';
import Link from 'next/link';
import { StatusBadge, type StatusKind } from '@/components/feedback/StatusBadge';

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;

export interface TraceListItem {
    key: string;
    traceId: string;
    agent?: string;
    task?: string;
    timestamp: string;
    faults: string[];
    status: { kind: StatusKind; label: string };
    href?: string;
    onSelect: () => void;
}

export function TraceListStats({ children }: { children: ReactNode }) {
    return <div className="mb-3 grid grid-cols-4 gap-[9px]">{children}</div>;
}

export function TraceListTable({ rows, loading, locale, emptyLabel, statusLabel }: {
    rows: TraceListItem[];
    loading: boolean;
    locale: string;
    emptyLabel: string;
    statusLabel: string;
}) {
    return (
        <div className="ai-card shrink-0" style={{ overflowX: 'auto' }}>
            {loading ? (
                <div style={{ padding: '40px 0', textAlign: 'center', color: 'var(--foreground-muted)', fontSize: 12 }}>
                    {locale === 'zh' ? '加载中...' : 'Loading...'}
                </div>
            ) : rows.length === 0 ? (
                <div style={{ padding: '40px 18px', textAlign: 'center', color: 'var(--foreground-muted)', fontSize: 12 }}>
                    {emptyLabel}
                </div>
            ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, tableLayout: 'fixed' }}>
                    <thead>
                        <tr style={{ background: 'var(--background-secondary)', textAlign: 'left' }}>
                            <Th width={120}>Trace ID</Th>
                            <Th width={120}>Agent</Th>
                            <Th width={110}>{statusLabel}</Th>
                            <Th>{locale === 'zh' ? '任务内容' : 'Task'}</Th>
                            <Th width={160}>{locale === 'zh' ? '故障摘要' : 'Summary'}</Th>
                            <Th width={170}>{locale === 'zh' ? '执行时间' : 'Time'}</Th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map(row => <TraceListRow key={row.key} row={row} locale={locale} />)}
                    </tbody>
                </table>
            )}
        </div>
    );
}

export function TraceListStat({ label, value, sub, accent, truncate }: { label: string; value: string; sub?: string; accent?: 'warning' | 'error'; truncate?: boolean }) {
    const color = accent === 'error' ? 'var(--error)' : accent === 'warning' ? 'var(--warning)' : 'var(--foreground)';
    return (
        <div className="ai-stat">
            <div className="ai-stat-lbl">{label}</div>
            <div className="ai-stat-val" style={{ color, overflow: truncate ? 'hidden' : undefined, textOverflow: truncate ? 'ellipsis' : undefined, whiteSpace: truncate ? 'nowrap' : undefined }}>
                {value}
            </div>
            {sub && <div className="ai-stat-d" style={{ color: 'var(--foreground-muted)' }}>{sub}</div>}
        </div>
    );
}

function Th({ children, width, align }: { children: React.ReactNode; width?: number; align?: 'left' | 'right' | 'center' }) {
    return (
        <th
            style={{
                padding: '7px 12px',
                fontSize: 10.5,
                fontWeight: 500,
                color: 'var(--foreground-muted)',
                borderBottom: '1px solid var(--border)',
                textAlign: align || 'left',
                whiteSpace: 'nowrap',
                width,
            }}
        >
            {children}
        </th>
    );
}

function TraceListRow({ row, locale }: { row: TraceListItem; locale: string }) {
    return (
        <tr
            onClick={row.onSelect}
            style={{
                cursor: 'pointer',
                borderBottom: '1px solid var(--table-row-border)',
                transition: 'background .1s',
            }}
            onMouseEnter={ev => ((ev.currentTarget as HTMLElement).style.background = 'var(--background-secondary)')}
            onMouseLeave={ev => ((ev.currentTarget as HTMLElement).style.background = 'transparent')}
        >
            <Td>
                {row.href ? <Link href={row.href} title={row.traceId} onClick={event => event.stopPropagation()}
                    className="font-mono text-[10.5px] text-foreground-muted hover:underline">
                    {row.traceId.slice(0, 14) || '-'}
                </Link> : <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--foreground-muted)' }}>
                    {row.traceId.slice(0, 14) || '-'}
                </span>}
            </Td>
            <Td truncate>
                <span title={row.agent || '-'} style={{ fontSize: 11, color: 'var(--foreground)' }}>
                    {row.agent || '-'}
                </span>
            </Td>
            <Td>
                <StatusBadge status={row.status.kind} label={row.status.label} />
            </Td>
            <Td truncate>
                <span title={row.task} style={{ color: 'var(--foreground)' }}>
                    {row.task || (locale === 'zh' ? '(无问题)' : '(no query)')}
                </span>
            </Td>
            <Td>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {row.faults.slice(0, 2).map((type, idx) => (
                        <span key={idx} className="ai-badge ai-badge-r" style={{ fontSize: 9 }}>{type}</span>
                    ))}
                    {row.faults.length > 2 && <span style={{ fontSize: 9, color: 'var(--foreground-muted)' }}>+{row.faults.length - 2}</span>}
                </div>
            </Td>
            <Td>
                <span style={{ fontSize: 10, color: 'var(--foreground-secondary)', fontFamily: 'var(--font-mono)' }}>
                    {new Date(row.timestamp).toLocaleString()}
                </span>
            </Td>
        </tr>
    );
}

function Td({ children, align, truncate }: { children: React.ReactNode; align?: 'left' | 'right' | 'center'; truncate?: boolean }) {
    return (
        <td
            style={{
                padding: '7px 12px',
                fontSize: 11.5,
                textAlign: align || 'left',
                color: 'var(--foreground)',
                ...(truncate
                    ? { maxWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }
                    : {}),
            }}
        >
            {children}
        </td>
    );
}

export function TraceListPagination({
    page, totalPages, pageSize, total, onPage, onPageSize, locale,
}: {
    page: number;
    totalPages: number;
    pageSize: number;
    total: number;
    onPage: (n: number) => void;
    onPageSize: (n: number) => void;
    locale: string;
}) {
    const start = (page - 1) * pageSize + 1;
    const end = Math.min(page * pageSize, total);
    const pages = pageNumbers(page, totalPages);
    return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, padding: '0 4px' }}>
            <div style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>
                {locale === 'zh'
                    ? `显示 ${start} 到 ${end}，共 ${total} 条`
                    : `Showing ${start}-${end} of ${total}`}
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button className="ai-btn-s" style={{ padding: '2px 8px', fontSize: 11, minWidth: 30 }} disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
                {pages.map((p, i) => p === '...' ? (
                    <span key={`ell-${i}`} style={{ color: 'var(--foreground-muted)', alignSelf: 'center', padding: '0 2px' }}>...</span>
                ) : (
                    <button
                        key={`p-${p}`}
                        className="ai-btn-s"
                        onClick={() => onPage(p as number)}
                        style={{
                            padding: '2px 8px',
                            fontSize: 11,
                            minWidth: 30,
                            background: p === page ? 'var(--primary-subtle)' : 'var(--card-bg)',
                            color: p === page ? 'var(--primary)' : 'var(--foreground-secondary)',
                            borderColor: p === page ? 'var(--primary-subtle-border)' : 'var(--border)',
                        }}
                    >
                        {p}
                    </button>
                ))}
                <button className="ai-btn-s" style={{ padding: '2px 8px', fontSize: 11, minWidth: 30 }} disabled={page >= totalPages} onClick={() => onPage(page + 1)}>›</button>
                <select value={pageSize} onChange={e => onPageSize(Number(e.target.value))} className="ai-chip" style={{ height: 24, padding: '2px 22px 2px 6px', fontSize: 11, marginLeft: 8 }}>
                    {PAGE_SIZE_OPTIONS.map(s => (
                        <option key={s} value={s}>
                            {s} {locale === 'zh' ? '条/页' : '/page'}
                        </option>
                    ))}
                </select>
            </div>
        </div>
    );
}

function pageNumbers(current: number, total: number): (number | '...')[] {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    if (current <= 3) return [1, 2, 3, 4, '...', total];
    if (current >= total - 2) return [1, '...', total - 3, total - 2, total - 1, total];
    return [1, '...', current - 1, current, current + 1, '...', total];
}

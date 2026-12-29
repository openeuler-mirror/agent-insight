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
import { StatusBadge, type StatusKind } from '@/components/shared/feedback/StatusBadge';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';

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
  const ui = useDiagnosisText();
    return <div className="mb-3 grid grid-cols-4 gap-[9px]">{ui.label(children)}</div>;
}

export function TraceListTable({ rows, loading, locale, emptyLabel, statusLabel }: {
    rows: TraceListItem[];
    loading: boolean;
    locale: string;
    emptyLabel: string;
    statusLabel: string;
}) {
  const ui = useDiagnosisText();
    return (
        <div className="ai-card shrink-0" style={{ overflowX: 'auto' }}>
            {loading ? (
                <div style={{ padding: '40px 0', textAlign: 'center', color: 'var(--foreground-muted)', fontSize: 12 }}>
                    {ui.label(locale === 'zh' ? ui("diagnosis.workbench.514c33af5c") : 'Loading...')}
                </div>
            ) : rows.length === 0 ? (
                <div style={{ padding: '40px 18px', textAlign: 'center', color: 'var(--foreground-muted)', fontSize: 12 }}>
                    {ui.label(emptyLabel)}
                </div>
            ) : (
                <table style={{ width: '100%', minWidth: 920, borderCollapse: 'collapse', fontSize: 11.5, tableLayout: 'fixed' }}>
                    <thead>
                        <tr style={{ background: 'var(--background-secondary)', textAlign: 'left' }}>
                            <Th width={120}>{ui('diagnosis.workspace.traceOrReport')}</Th>
                            <Th width={120}>{ui('common.agent')}</Th>
                            <Th width={110}>{ui.label(statusLabel)}</Th>
                            <Th>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.a8766fd548") : 'Task')}</Th>
                            <Th width={240}>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.78220457f0") : 'Summary')}</Th>
                            <Th width={170}>{ui.label(locale === 'zh' ? ui("diagnosis.workbench.68f17a6c71") : 'Time')}</Th>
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
  const ui = useDiagnosisText();
    const color = accent === 'error' ? 'var(--error)' : accent === 'warning' ? 'var(--warning)' : 'var(--foreground)';
    return (
        <div className="ai-stat">
            <div className="ai-stat-lbl">{ui.label(label)}</div>
            <div className="ai-stat-val" style={{ color, overflow: truncate ? 'hidden' : undefined, textOverflow: truncate ? 'ellipsis' : undefined, whiteSpace: truncate ? 'nowrap' : undefined }}>
                {ui.label(value)}
            </div>
            {sub && <div className="ai-stat-d" style={{ color: 'var(--foreground-muted)' }}>{ui.label(sub)}</div>}
        </div>
    );
}

function Th({ children, width, align }: { children: React.ReactNode; width?: number; align?: 'left' | 'right' | 'center' }) {
  const ui = useDiagnosisText();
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
            {ui.label(children)}
        </th>
    );
}

function TraceListRow({ row, locale }: { row: TraceListItem; locale: string }) {
    const ui = useDiagnosisText();
    const task = ui.label(row.task);
    const faults = ui.label(row.faults);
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
                {row.href ? <Link href={row.href} title={ui.label(row.traceId)} onClick={event => event.stopPropagation()}
                    className="font-mono text-[10.5px] text-foreground-muted hover:underline">
                    {row.traceId ? ui.label(row.traceId.slice(0, 14)) : ui('diagnosis.workspace.viewReport')}
                </Link> : <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--foreground-muted)' }}>
                    {ui.label(row.traceId.slice(0, 14) || '-')}
                </span>}
            </Td>
            <Td truncate>
                <span title={ui.label(row.agent || '-')} style={{ fontSize: 11, color: 'var(--foreground)' }}>
                    {ui.label(row.agent || '-')}
                </span>
            </Td>
            <Td>
                <StatusBadge status={row.status.kind} label={row.status.label} />
            </Td>
            <Td truncate title={task ? ui('diagnosis.traceList.taskTooltip', { task }) : undefined}>
                {task || (locale === 'zh' ? ui("diagnosis.workbench.bd68dd0a17") : '(no query)')}
            </Td>
            <Td title={faults.length ? ui('diagnosis.traceList.summaryTooltip', { faults: faults.join('\n') }) : undefined}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {faults.slice(0, 2).map((type, idx) => (
                        <span key={idx} className="ai-badge ai-badge-r" style={{
                            fontSize: 9, minWidth: 0,
                            ...(idx === 0 && faults.length > 1 ? { maxWidth: '45%' } : { flexShrink: 1 }),
                        }}>
                            <span className="truncate">{type}</span>
                        </span>
                    ))}
                    {faults.length > 2 && <span style={{ flexShrink: 0, fontSize: 9, color: 'var(--foreground-muted)' }}>+{faults.length - 2}</span>}
                </div>
            </Td>
            <Td>
                <span style={{ fontSize: 10, color: 'var(--foreground-secondary)', fontFamily: 'var(--font-mono)' }}>
                    {ui.label(new Date(row.timestamp).toLocaleString())}
                </span>
            </Td>
        </tr>
    );
}

function Td({ children, align, truncate, title }: { children: React.ReactNode; align?: 'left' | 'right' | 'center'; truncate?: boolean; title?: string }) {
  const ui = useDiagnosisText();
    return (
        <td
            title={title}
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
            {ui.label(children)}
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
  const ui = useDiagnosisText();
    const start = (page - 1) * pageSize + 1;
    const end = Math.min(page * pageSize, total);
    const pages = pageNumbers(page, totalPages);
    return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, padding: '0 4px' }}>
            <div style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>
                {ui.label(locale === 'zh'
                    ? ui("diagnosis.workbench.7aaa7f318b",{value0:(start),value1:(end),value2:(total)})
                    : `Showing ${start}-${end} of ${total}`)}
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
                        {ui.label(p)}
                    </button>
                ))}
                <button className="ai-btn-s" style={{ padding: '2px 8px', fontSize: 11, minWidth: 30 }} disabled={page >= totalPages} onClick={() => onPage(page + 1)}>›</button>
                <select value={pageSize} onChange={e => onPageSize(Number(e.target.value))} className="ai-chip" style={{ height: 24, padding: '2px 22px 2px 6px', fontSize: 11, marginLeft: 8 }}>
                    {PAGE_SIZE_OPTIONS.map(s => (
                        <option key={s} value={s}>
                            {ui.label(s)} {ui.label(locale === 'zh' ? ui("diagnosis.workbench.2189643c96") : '/page')}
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

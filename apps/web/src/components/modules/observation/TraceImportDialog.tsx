'use client';

/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a file at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import * as React from 'react';
import { AlertTriangle, Check, Clock, ExternalLink, FileText, Info, Loader2, Plus, RotateCcw, X, XCircle } from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import { Button } from '@/components/shared/ui/button';
import { ApiRequestError, createObservationClient, errorMessage, type TraceImportResult } from '@/lib/api/modules/observation/observation';
import { useI18n } from '@/i18n/provider';

const api = createObservationClient();
const maxFileBytes = 50 * 1024 * 1024;
const basePath = process.env.NEXT_PUBLIC_URL_PREFIX || '';

type ImportPhase = 'select' | 'running' | 'done';
type ItemStatus = 'waiting' | 'importing' | 'success' | 'failed' | 'stopped';
type ResultFilter = 'all' | 'success' | 'failed' | 'pending';
type ImportFailure = { recoverable?: boolean; reasonShort: string; reasonDetail: string };
type ImportOutcome = ({ status: 'failed' } & ImportFailure) | { status: 'success'; result: TraceImportResult };

interface BatchItem {
    id: number;
    file: File;
    status: ItemStatus;
    recoverable?: boolean;
    reasonShort?: string;
    reasonDetail?: string;
    result?: TraceImportResult;
}

function formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileFailure(error: unknown, zh: boolean): ImportFailure {
    const status = error instanceof ApiRequestError ? error.status : undefined;
    const recoverable = status === undefined || status === 429 || status >= 500;
    const reasonShort = status === 413 ? (zh ? '文件超过服务端大小限制' : 'Exceeds the server file size limit')
        : recoverable ? (zh ? '服务暂时不可用' : 'Service unavailable')
        : (zh ? '文件校验未通过' : 'Validation failed');
    return { recoverable, reasonShort, reasonDetail: errorMessage(error) };
}

async function importOne(projectId: string, file: File, zh: boolean): Promise<ImportOutcome> {
    if (file.size > maxFileBytes) {
        const reason = zh ? '文件超过单文件 50 MB 限制' : 'Exceeds the 50 MB limit';
        return { status: 'failed', reasonShort: reason, reasonDetail: reason };
    }
    let content: ArrayBuffer;
    try {
        content = await file.arrayBuffer();
    } catch {
        const reason = zh ? '无法读取所选文件，请重新选择该文件。' : 'Could not read the selected file. Select it again.';
        return { status: 'failed', reasonShort: reason, reasonDetail: reason };
    }
    try {
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content));
    } catch {
        return { status: 'failed', reasonShort: zh ? '无法解析为 JSON' : 'Invalid JSON',
            reasonDetail: zh ? '文件无法解析为 JSON，请检查文件内容。' : 'The file could not be parsed as JSON.' };
    }
    try {
        return { status: 'success', result: await api.importTrace(projectId, content) };
    } catch (error) {
        return { status: 'failed', ...fileFailure(error, zh) };
    }
}

export function TraceImportDialog({ projectId, onClose, onImported }: {
    projectId: string;
    onClose(): void;
    onImported(): void;
}) {
    const { locale, t } = useI18n();
    const zh = locale === 'zh';
    const titleId = React.useId();
    const confirmTitleId = React.useId();
    const dialog = React.useRef<HTMLDialogElement>(null);
    const confirmDialog = React.useRef<HTMLDialogElement>(null);
    const inputRef = React.useRef<HTMLInputElement>(null);
    const idSeqRef = React.useRef(0);
    const itemsRef = React.useRef<BatchItem[]>([]);
    const stopRequestedRef = React.useRef(false);
    const queueRunningRef = React.useRef(false);
    const mounted = React.useRef(false);

    const [phase, setPhase] = React.useState<ImportPhase>('select');
    const [items, setItems] = React.useState<BatchItem[]>([]);
    const [stopRequested, setStopRequested] = React.useState(false);
    const [filter, setFilter] = React.useState<ResultFilter>('all');
    const [expandedId, setExpandedId] = React.useState<number>();
    const [dragOver, setDragOver] = React.useState(false);
    const [stoppedCount, setStoppedCount] = React.useState(0);

    React.useEffect(() => {
        mounted.current = true;
        dialog.current?.showModal();
        return () => { mounted.current = false; };
    }, []);

    function updateItems(update: (current: BatchItem[]) => BatchItem[]) {
        itemsRef.current = update(itemsRef.current);
        if (mounted.current) setItems(itemsRef.current);
    }

    function addFiles(list: FileList | null) {
        const incoming = Array.from(list ?? []).filter(file => file.name.toLowerCase().endsWith('.json'));
        if (!incoming.length) return;
        updateItems(current => [...current, ...incoming.map(file => ({ id: ++idSeqRef.current, file, status: 'waiting' as const }))]);
    }

    function removeItem(id: number) {
        updateItems(current => current.filter(item => item.id !== id));
    }

    async function runQueue() {
        if (queueRunningRef.current) return;
        queueRunningRef.current = true;
        stopRequestedRef.current = false;
        setStopRequested(false);
        setStoppedCount(0);
        setPhase('running');
        let imported = false;
        try {
            while (mounted.current && !stopRequestedRef.current) {
                const next = itemsRef.current.find(item => item.status === 'waiting');
                if (!next) break;
                updateItems(current => current.map(item => item.id === next.id ? { ...item, status: 'importing' } : item));
                const outcome = await importOne(projectId, next.file, zh);
                imported ||= outcome.status === 'success';
                updateItems(current => current.map(item => item.id === next.id
                    ? { id: item.id, file: item.file, ...outcome } : item));
            }
            if (mounted.current) setPhase('done');
        } finally {
            queueRunningRef.current = false;
            if (imported) onImported();
        }
    }

    function handleStop() {
        stopRequestedRef.current = true;
        setStopRequested(true);
        setStoppedCount(itemsRef.current.filter(item => item.status === 'waiting').length);
        updateItems(current => current.map(item => item.status === 'waiting' ? { ...item, status: 'stopped' } : item));
    }

    function retryItems(ids: number[]) {
        if (!ids.length || (stopRequestedRef.current && queueRunningRef.current)) return;
        updateItems(current => current.map(item => ids.includes(item.id)
            ? { id: item.id, file: item.file, status: 'waiting' } : item));
        void runQueue();
    }

    function handleRetryAll() {
        retryItems(itemsRef.current.filter(item => item.status === 'failed' && item.recoverable).map(item => item.id));
    }

    const counts = React.useMemo(() => {
        const success = items.filter(i => i.status === 'success').length;
        const failed = items.filter(i => i.status === 'failed').length;
        const importing = items.filter(i => i.status === 'importing').length;
        const waiting = items.filter(i => i.status === 'waiting').length;
        const stopped = items.filter(i => i.status === 'stopped').length;
        const processed = success + failed + stopped;
        const retryable = items.filter(i => i.status === 'failed' && i.recoverable).length;
        const pending = waiting + importing + stopped;
        return { success, failed, importing, waiting, stopped, processed, total: items.length, retryable, pending };
    }, [items]);

    const importingIndex = React.useMemo(
        () => items.findIndex(i => i.status === 'importing') + 1,
        [items],
    );

    const visibleItems = React.useMemo(() => {
        if (phase === 'select') return items;
        if (filter === 'success') return items.filter(i => i.status === 'success');
        if (filter === 'failed') return items.filter(i => i.status === 'failed');
        if (filter === 'pending') return items.filter(i => i.status === 'waiting' || i.status === 'importing' || i.status === 'stopped');
        return items;
    }, [items, filter, phase]);

    const headerTag = phase === 'select'
        ? (zh ? '选择文件' : 'Select files')
        : phase === 'running'
            ? (stopRequested ? (zh ? '停止中' : 'Stopping…') : (zh ? '进行中' : 'In progress'))
            : counts.stopped > 0
                ? (zh ? '已停止' : 'Stopped')
                : counts.failed > 0 ? (zh ? '部分失败' : 'Partially failed') : (zh ? '全部成功' : 'All imported');

    const statusBadge = (item: BatchItem) => {
        const map: Record<ItemStatus, { label: string; cls: string; icon: React.ReactNode }> = {
            success: {
                label: zh ? '导入成功' : 'Imported',
                cls: 'text-success bg-success-subtle border-success-border',
                icon: <Check className="size-3.5" aria-hidden />,
            },
            failed: {
                label: zh ? '导入失败' : 'Failed',
                cls: 'text-error bg-error-subtle border-error-border',
                icon: <XCircle className="size-3.5" aria-hidden />,
            },
            importing: {
                label: zh ? '导入中' : 'Importing',
                cls: 'text-primary bg-primary-subtle border-primary-border',
                icon: <Loader2 className="size-3.5 animate-spin" aria-hidden />,
            },
            waiting: {
                label: zh ? '等待导入' : 'Waiting',
                cls: 'text-foreground-muted bg-background-secondary border-border',
                icon: <Clock className="size-3.5" aria-hidden />,
            },
            stopped: {
                label: zh ? '已停止' : 'Stopped',
                cls: 'text-foreground-muted bg-background-secondary border-border',
                icon: <Clock className="size-3.5" aria-hidden />,
            },
        };
        const s = map[item.status];
        return (
            <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium', s.cls)}>
                {s.icon}
                {s.label}
            </span>
        );
    };

    function close() {
        confirmDialog.current?.close();
        dialog.current?.close();
        onClose();
    }

    function requestClose() {
        if (phase === 'running') confirmDialog.current?.showModal();
        else close();
    }

    function confirmCancel() {
        stopRequestedRef.current = true;
        close();
    }

    const filterTabs: Array<{ key: ResultFilter; label: string; count: number }> = [
        { key: 'all', label: zh ? '全部' : 'All', count: counts.total },
        { key: 'success', label: zh ? '成功' : 'Success', count: counts.success },
        { key: 'failed', label: zh ? '失败' : 'Failed', count: counts.failed },
        { key: 'pending', label: zh ? '未导入' : 'Not imported', count: counts.pending },
    ];

    return (
        <>
            <dialog
                ref={dialog}
                aria-labelledby={titleId}
                className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-3xl flex-col gap-4 overflow-hidden rounded-lg border border-card-border bg-card p-6 text-foreground shadow-lg backdrop:bg-[var(--overlay-bg)] open:flex"
                onCancel={event => { event.preventDefault(); requestClose(); }}
                onClick={event => {
                    if (event.target !== event.currentTarget) return;
                    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
                    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) requestClose();
                }}
            >
                <div className="flex flex-col gap-1.5 text-left">
                    <h2 id={titleId} className="flex items-center gap-2.5 text-lg font-semibold leading-tight">
                        {zh ? '批量导入 Trace' : 'Batch import traces'}
                        <span className="rounded-md border border-border bg-background-secondary px-2 py-0.5 text-xs font-medium text-foreground-muted">
                            {headerTag}
                        </span>
                    </h2>
                    <button type="button" aria-label={t('common.close')} onClick={requestClose}
                        className="absolute right-4 top-4 rounded-sm opacity-70 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring">
                        <X className="size-4" aria-hidden />
                    </button>
                </div>

                {phase === 'select' && (
                    <>
                        <div
                            className={cn(
                                'rounded-lg border border-dashed p-8 text-center transition-colors',
                                dragOver ? 'border-primary bg-primary-subtle' : 'border-border',
                            )}
                            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                            onDragLeave={() => setDragOver(false)}
                            onDrop={e => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
                        >
                            <FileText className="mx-auto size-8 text-foreground-muted" aria-hidden />
                            <p className="mt-3 text-sm font-medium">{zh ? '拖拽多个 Trace 文件到这里' : 'Drag multiple trace files here'}</p>
                            <p className="mt-1 text-xs text-foreground-muted">
                                {zh ? 'Agent Insight 导出的 JSON 文件 · 单个文件不超过 50 MB，受服务端上限约束' : 'JSON files exported from Agent Insight · 50 MB per file, subject to the server limit'}
                            </p>
                            <Button variant="outline" size="sm" className="mt-4" onClick={() => inputRef.current?.click()}>
                                <Plus className="size-3.5" aria-hidden />
                                {zh ? '选择文件' : 'Choose files'}
                            </Button>
                            <input
                                ref={inputRef}
                                type="file"
                                accept="application/json,.json"
                                multiple
                                className="hidden"
                                onChange={e => { addFiles(e.target.files); e.target.value = ''; }}
                            />
                        </div>
                        <p className="text-xs text-foreground-muted">
                            {zh ? '每个文件包含一条根 Trace 及其子 Agent。导入时会重新分配 Trace ID。' : 'Each file contains one root trace and its sub-agents. Import assigns a new trace ID.'}
                        </p>
                        {items.length > 0 && (
                            <div className="flex items-center justify-between border-b border-border pb-2">
                                <span className="text-sm font-medium text-primary">
                                    {zh ? `已选择 ${items.length}` : `${items.length} selected`}
                                </span>
                                <span className="text-xs text-foreground-muted">
                                    {zh ? `${items.length} 个文件` : `${items.length} files`}
                                </span>
                            </div>
                        )}
                    </>
                )}

                {phase !== 'select' && (
                    <>
                        <div className="space-y-2.5">
                            <div className="flex items-center justify-between text-sm">
                                <span className="font-medium">
                                    {phase === 'running'
                                        ? (zh ? `正在导入第 ${importingIndex} 个文件` : `Importing file ${importingIndex}`)
                                        : counts.failed > 0
                                            ? (zh ? '导入完成，部分文件失败' : 'Import finished, some files failed')
                                            : (zh ? '导入完成' : 'Import finished')}
                                </span>
                                <span className="text-foreground-muted">
                                    {counts.processed} / {counts.total} {zh ? '已处理' : 'processed'}
                                </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-background-secondary">
                                <div className="flex h-full">
                                    <div className="bg-success" style={{ width: `${(counts.success / Math.max(1, counts.total)) * 100}%` }} />
                                    <div className="bg-error" style={{ width: `${(counts.failed / Math.max(1, counts.total)) * 100}%` }} />
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-foreground-muted">
                                <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-success" />{zh ? `成功 ${counts.success}` : `Success ${counts.success}`}</span>
                                <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-error" />{zh ? `失败 ${counts.failed}` : `Failed ${counts.failed}`}</span>
                                <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-primary" />{zh ? `导入中 ${counts.importing}` : `Importing ${counts.importing}`}</span>
                                <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-foreground-muted" />{zh ? `等待 ${counts.waiting}` : `Waiting ${counts.waiting}`}</span>
                                {counts.stopped > 0 && <span className="inline-flex items-center gap-1.5">{zh ? `已停止 ${counts.stopped}` : `Stopped ${counts.stopped}`}</span>}
                            </div>
                        </div>

                        {phase === 'running' && (
                            <div className="flex items-start gap-2 rounded-md border border-border bg-background-secondary p-3 text-xs text-foreground-muted">
                                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                                <span>{zh ? '单个文件失败不会中断其余导入。请保持当前页面打开。' : 'One file failing does not interrupt the others. Keep this page open.'}</span>
                            </div>
                        )}
                        {phase === 'done' && counts.failed > 0 && (
                            <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-subtle p-3 text-xs text-warning">
                                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                                <span>{zh ? '成功文件已保存。失败文件可单独处理，无需重新导入成功文件。' : 'Imported files are saved. Handle failed files separately; imported files are never re-imported.'}</span>
                            </div>
                        )}
                        {stopRequested && <p role="status" className="text-xs text-foreground-muted">
                                    {zh
                                        ? `已停止后续导入：${stoppedCount} 个文件不会再开始，当前文件继续完成。`
                                        : `Remaining imports stopped: ${stoppedCount} file(s) will not start; the current file will finish.`}
                                </p>}

                        <div className="flex items-center justify-between border-b border-border pb-2">
                            <div className="flex items-center gap-1">
                                {filterTabs.map(tabData => (
                                    <button
                                        key={tabData.key}
                                        type="button"
                                        aria-pressed={filter === tabData.key}
                                        onClick={() => setFilter(tabData.key)}
                                        className={cn(
                                            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                            filter === tabData.key
                                                ? 'bg-background-secondary text-foreground'
                                                : 'text-foreground-muted hover:text-foreground',
                                        )}
                                    >
                                        {tabData.label} {tabData.count}
                                    </button>
                                ))}
                            </div>
                            <span className="text-xs text-foreground-muted">
                                {zh ? `${items.length} 个文件` : `${items.length} files`}
                            </span>
                        </div>
                    </>
                )}

                <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
                    {visibleItems.length === 0 ? (
                        <p className="py-8 text-center text-sm text-foreground-muted">
                            {phase === 'select'
                                ? (zh ? '尚未选择文件' : 'No files selected')
                                : (zh ? '没有符合条件的文件' : 'No files match this filter')}
                        </p>
                    ) : (
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-border text-left text-xs text-foreground-muted">
                                    <th className="py-2 pr-3 font-medium">{zh ? '文件 / Trace' : 'File / Trace'}</th>
                                    <th className="py-2 pr-3 font-medium">{zh ? '导入状态' : 'Status'}</th>
                                    <th className="py-2 text-right font-medium">{zh ? '操作' : 'Actions'}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {visibleItems.map(item => (
                                    <React.Fragment key={item.id}>
                                        <tr className="border-b border-border/60 align-middle">
                                            <td className="py-2.5 pr-3">
                                                <div className="flex items-start gap-2.5">
                                                    <FileText className="mt-0.5 size-4 shrink-0 text-foreground-muted" aria-hidden />
                                                    <div className="min-w-0">
                                                        <p className="break-all font-medium">{item.file.name}</p>
                                                        <p className="mt-0.5 text-xs text-foreground-muted">
                                                            {formatBytes(item.file.size)}
                                                            {item.result && (
                                                                <>
                                                                    {item.result.spanCount === undefined
                                                                        ? (zh
                                                                            ? ` · ${item.result.executionCount} 条 Trace · ${item.result.subagentCount} 个子 Agent`
                                                                            : ` · ${item.result.executionCount} trace · ${item.result.subagentCount} subagents`)
                                                                        : ` · ${item.result.spanCount} Span`}
                                                                    {zh ? ' · ID 已重映射' : ' · ID remapped'}
                                                                </>
                                                            )}
                                                        </p>
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="py-2.5 pr-3">
                                                {statusBadge(item)}
                                                {item.status === 'importing' && (
                                                    <p className="mt-1 text-xs text-foreground-muted">
                                                        {zh ? '正在处理完整链路…' : 'Processing the full trace…'}
                                                    </p>
                                                )}
                                                {item.status === 'failed' && (
                                                    <p className="mt-1 text-xs text-error">{item.reasonShort}</p>
                                                )}
                                            </td>
                                            <td className="py-2.5 text-right">
                                                {phase === 'select' && (
                                                    <button
                                                        type="button"
                                                        className="text-xs font-medium text-foreground-muted hover:text-foreground"
                                                        onClick={() => removeItem(item.id)}
                                                    >
                                                        {zh ? '移除' : 'Remove'}
                                                    </button>
                                                )}
                                                {item.status === 'success' && item.result && (
                                                    <a href={`${basePath}/trace/${encodeURIComponent(item.result.rootExecutionId)}`}
                                                        target="_blank" rel="noopener"
                                                        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                                                        {zh ? '查看 Trace' : 'View trace'}
                                                        <ExternalLink className="size-3" aria-hidden />
                                                    </a>
                                                )}
                                                {item.status === 'failed' && (
                                                    <button
                                                        type="button"
                                                        className="text-xs font-medium text-primary hover:underline"
                                                        aria-expanded={expandedId === item.id}
                                                        onClick={() => setExpandedId(cur => cur === item.id ? undefined : item.id)}
                                                    >
                                                        {zh ? '查看原因' : 'View reason'}
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                        {item.status === 'failed' && expandedId === item.id && (
                                            <tr className="border-b border-border/60">
                                                <td colSpan={3} className="pb-3">
                                                    <div className="rounded-md border border-border bg-background-secondary p-3 text-xs text-foreground-muted">
                                                        <p className="font-medium text-foreground">{item.file.name}</p>
                                                        <p className="mt-1.5">{item.reasonDetail}</p>
                                                        {item.recoverable && (
                                                            <Button
                                                                variant="outline"
                                                                size="sm"
                                                                className="mt-2"
                                                                disabled={phase === 'running' && stopRequested}
                                                                onClick={() => retryItems([item.id])}
                                                            >
                                                                <RotateCcw className="size-3.5" aria-hidden />
                                                                {zh ? '重试此文件' : 'Retry this file'}
                                                            </Button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
                    {phase === 'select' && (
                        <>
                            <Button variant="outline" onClick={close}>{zh ? '取消' : 'Cancel'}</Button>
                            <Button disabled={!items.length} onClick={() => void runQueue()}>
                                {zh ? `开始导入 ${items.length} 个文件` : `Start importing ${items.length} file(s)`}
                            </Button>
                        </>
                    )}
                    {phase === 'running' && (
                        <>
                            <Button variant="outline" disabled={stopRequested} onClick={handleStop}>
                                {stopRequested ? (zh ? '已停止后续导入' : 'Remaining imports stopped') : (zh ? '停止后续导入' : 'Stop remaining imports')}
                            </Button>
                            <Button variant="outline" onClick={requestClose}>{t('common.cancel')}</Button>
                        </>
                    )}
                    {phase === 'done' && (
                        <>
                            {counts.retryable > 0 && (
                                <Button variant="outline" onClick={handleRetryAll}>
                                    <RotateCcw className="size-3.5" aria-hidden />
                                    {zh ? `重试可恢复失败项 (${counts.retryable})` : `Retry recoverable failures (${counts.retryable})`}
                                </Button>
                            )}
                            <Button onClick={close}>{zh ? '关闭' : 'Close'}</Button>
                        </>
                    )}
                </div>
            </dialog>
            <dialog ref={confirmDialog} aria-labelledby={confirmTitleId}
                onCancel={event => { event.preventDefault(); confirmDialog.current?.close(); }}
                className="fixed inset-0 m-auto w-[min(340px,calc(100%-2rem))] rounded-lg border border-border bg-background p-5 text-foreground shadow-lg backdrop:bg-background/40">
                <h3 id={confirmTitleId} className="text-base font-semibold">{zh ? '确认取消导入？' : 'Cancel this import?'}</h3>
                <p className="mt-2 text-sm text-foreground-muted">
                    {zh ? '未导入的停止导入，正在导入的等待导入完成，是否确认取消？' : 'Files not yet imported will stop; files currently importing will finish. Confirm cancel?'}
                </p>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                    <Button variant="outline" onClick={() => confirmDialog.current?.close()}>{zh ? '暂不取消' : 'Not now'}</Button>
                    <Button onClick={confirmCancel}>{zh ? '确认取消' : 'Confirm cancel'}</Button>
                </div>
            </dialog>
        </>
    );
}

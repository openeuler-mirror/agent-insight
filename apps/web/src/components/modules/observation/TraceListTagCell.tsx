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

import { Check, Plus, X as XIcon } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { createTraceOperations, type ExecutionTag } from '@/lib/api/modules/observation/trace-operations';
import { createVersionManagementApi, type TagKind, type TraceTag, type TraceTagDraft } from '@/lib/api/modules/observation/version-management';
import { clusterTraceTagsByPrefix, fitTraceTagCount } from '@/lib/modules/observation/trace-tag-clustering';
import { cn } from '@/lib/shared/utils';

const api = createTraceOperations();
const catalog = createVersionManagementApi();
const emptyTags: readonly ExecutionTag[] = [];

function UserTagChip({
    tag,
    className,
}: {
    tag: ExecutionTag;
    className?: string;
}) {
    return (
        <span
            title={tag.name}
            className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-foreground leading-none',
                className,
            )}
            // 标签色只用于描边/淡底，文字保持前景色：用户可自选任意颜色，
            // 直接拿它当文字色在深浅主题下都可能读不清。
            style={{
                borderColor: `color-mix(in srgb, ${tag.color} 40%, transparent)`,
                backgroundColor: `color-mix(in srgb, ${tag.color} 12%, transparent)`,
            }}
        >
            <span className="size-1.5 rounded-full shrink-0" style={{ backgroundColor: tag.color }} aria-hidden />
            <span className="truncate">{tag.name}</span>
        </span>
    );
}

export function TraceListTagCell({
    projectId,
    executionId,
    tags: selectedTags = emptyTags,
    availableTags,
    onTagsChanged,
    onTagCreated,
    mode = 'cell',
    disabledReason,
}: {
    projectId: string;
    executionId: string;
    tags?: readonly ExecutionTag[];
    availableTags: readonly TraceTag[];
    onTagsChanged: (executionId: string, tags: ExecutionTag[]) => void;
    onTagCreated: (tag: TraceTag) => void;
    mode?: 'cell' | 'button';
    disabledReason?: string;
}) {
    const { t, localeTag } = useI18n();
    const selectedIds = useMemo(() => new Set(selectedTags.map(tag => tag.id)), [selectedTags]);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<unknown>();
    const [newName, setNewName] = useState('');
    const [newKind, setNewKind] = useState<TagKind>('business');
    const [newColor, setNewColor] = useState('#6366f1');
    const tagAreaRef = useRef<HTMLSpanElement>(null);
    const tagMeasureRef = useRef<HTMLSpanElement>(null);
    const [visibleTagCount, setVisibleTagCount] = useState(selectedTags.length);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const popoverId = useId();
    const headingId = useId();
    const mutation = useRef<AbortController | null>(null);
    const createdTag = useRef<{ draft: TraceTagDraft; id: string } | undefined>(undefined);

    useEffect(() => () => mutation.current?.abort(), []);

    function positionPopover() {
        const content = contentRef.current;
        const trigger = triggerRef.current;
        if (!content || !trigger) return;
        const rect = trigger.getBoundingClientRect();
        const { clientWidth, clientHeight } = document.documentElement;
        const gap = 6;
        const padding = 16;
        const panelWidth = Math.min(480, clientWidth - padding * 2);
        const left = Math.min(Math.max(padding, rect.left), clientWidth - padding - panelWidth);
        const above = rect.top - gap - padding;
        const below = clientHeight - rect.bottom - gap - padding;
        const useAbove = below < content.scrollHeight && above > below;
        content.style.inset = 'auto';
        content.style.left = left + 'px';
        content.style.maxHeight = Math.max(0, useAbove ? above : below) + 'px';
        if (useAbove) content.style.bottom = clientHeight - rect.top + gap + 'px';
        else content.style.top = rect.bottom + gap + 'px';
    }

    useLayoutEffect(() => {
        if (!open) return;
        positionPopover();
        function reposition(event: Event) {
            if (event.target instanceof Node && contentRef.current?.contains(event.target)) return;
            positionPopover();
        }
        window.addEventListener('resize', reposition);
        window.addEventListener('scroll', reposition, true);
        return () => {
            window.removeEventListener('resize', reposition);
            window.removeEventListener('scroll', reposition, true);
        };
    }, [open]);

    async function change(run: (signal: AbortSignal) => Promise<ExecutionTag[]>) {
        if (mutation.current) return;
        const active = mutation.current = new AbortController();
        setBusy(true);
        setError(undefined);
        try {
            const updated = await run(active.signal);
            if (!active.signal.aborted) onTagsChanged(executionId, updated);
        } catch (failure) {
            if (!active.signal.aborted) setError(failure);
        } finally {
            mutation.current = null;
            if (!active.signal.aborted) setBusy(false);
        }
    }

    function toggleTag(tag: ExecutionTag) {
        return change(signal => selectedIds.has(tag.id)
            ? api.removeTag(projectId, executionId, tag.id, signal)
            : api.addTags(projectId, executionId, [tag.id], signal));
    }

    function createAndAttachTag() {
        const name = newName.trim();
        if (!name) return;
        void change(async signal => {
            const draft = { name, kind: newKind, color: newColor, description: '' };
            let created = createdTag.current;
            if (!created || created.draft.name !== draft.name || created.draft.kind !== draft.kind || created.draft.color !== draft.color) {
                const id = await catalog.save(projectId, draft, undefined, signal);
                signal.throwIfAborted();
                created = { draft, id };
                createdTag.current = created;
                onTagCreated({ ...draft, id, usageCount: 0 });
            }
            const id = created.id;
            const updated = await api.addTags(projectId, executionId, [id], signal);
            signal.throwIfAborted();
            createdTag.current = undefined;
            setNewName('');
            setNewKind('business');
            setNewColor('#6366f1');
            return updated;
        });
    }

    const catalogTags = useMemo(() => open
        ? [...new Map([...selectedTags, ...availableTags].map(tag => [tag.id, tag])).values()]
        : [], [open, selectedTags, availableTags]);
    const versionTags = catalogTags.filter(tag => tag.kind === 'version');
    const businessTags = catalogTags.filter(tag => tag.kind === 'business');

    useEffect(() => {
        if (mode !== 'cell' || selectedTags.length === 0) return;
        const area = tagAreaRef.current;
        const measurements = tagMeasureRef.current;
        if (!area || !measurements) return;

        const measure = () => {
            const tagWidths = Array.from(
                measurements.querySelectorAll<HTMLElement>('[data-trace-tag-measure]'),
                element => element.getBoundingClientRect().width,
            );
            const overflowWidths = Array(selectedTags.length + 1).fill(0);
            measurements
                .querySelectorAll<HTMLElement>('[data-trace-tag-overflow]')
                .forEach(element => {
                    const count = Number(element.dataset.traceTagOverflow);
                    if (Number.isInteger(count) && count > 0) {
                        overflowWidths[count] = element.getBoundingClientRect().width;
                    }
                });
            const nextCount = fitTraceTagCount({
                availableWidth: area.clientWidth,
                tagWidths,
                overflowWidths,
            });
            setVisibleTagCount(previous => previous === nextCount ? previous : nextCount);
        };

        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(area);
        return () => observer.disconnect();
    }, [mode, selectedTags]);

    const visibleTags = selectedTags.slice(0, visibleTagCount);
    const overflowCount = selectedTags.length - visibleTags.length;
    const allTagNames = selectedTags.map(tag => tag.name).join(localeTag.startsWith('zh') ? '、' : ', ');

    const triggerAttributes = {
        ref: triggerRef,
        popoverTarget: popoverId,
        'aria-label': t('tracePage.editTags'),
        'aria-expanded': open,
        'aria-haspopup': 'dialog',
        disabled: Boolean(disabledReason),
    } as const;

    const trigger = mode === 'button' ? (
        <button
            {...triggerAttributes}
            type="button"
            title={disabledReason ?? (selectedTags.length > 0 ? allTagNames : t('tracePage.editTags'))}
            onClick={ev => ev.stopPropagation()}
            className="group/tag inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border-dark bg-card px-2 py-0.5 text-xs hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            {selectedTags.length > 0 && (
                <span className="flex flex-wrap items-center gap-1">
                    {selectedTags.map(tag => <UserTagChip key={tag.id} tag={tag} />)}
                </span>
            )}
            <span className="inline-flex items-center gap-1 text-foreground-muted group-hover/tag:text-primary">
                <Plus className="size-3.5" aria-hidden />
                {selectedTags.length === 0 && t('tracePage.addTag')}
            </span>
        </button>
    ) : (
        <button
            {...triggerAttributes}
            type="button"
            className="group/tag relative flex min-h-7 w-full min-w-0 items-center gap-1 overflow-hidden rounded-sm px-1 py-0.5 text-left hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={selectedTags.length > 0 ? allTagNames : t('tracePage.editTags')}
            onClick={ev => ev.stopPropagation()}
        >
            {selectedTags.length === 0 ? (
                // 空态给一个虚线占位，而不是让一个孤立的 + 图标浮在列宽最右侧
                <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-border-dark px-2 py-0.5 text-xs text-foreground-muted group-hover/tag:border-primary group-hover/tag:text-primary">
                    <Plus className="size-3" aria-hidden />
                    {t('tracePage.addTag')}
                </span>
            ) : (
                <>
                    <span ref={tagAreaRef} className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                        {visibleTags.map(tag => (
                            <UserTagChip key={tag.id} tag={tag} className="min-w-12 shrink" />
                        ))}
                        {overflowCount > 0 && (
                            <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-xs tabular-nums text-foreground-muted">
                                +{overflowCount}
                            </span>
                        )}
                    </span>
                    <span className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-full text-foreground-muted transition-colors group-hover/tag:bg-primary-subtle group-hover/tag:text-primary">
                        <Plus className="size-3.5" aria-hidden />
                    </span>
                    <span
                        ref={tagMeasureRef}
                        className="pointer-events-none absolute invisible left-0 top-0 flex items-center gap-1 whitespace-nowrap"
                        aria-hidden
                    >
                        {selectedTags.map(tag => (
                            <span key={tag.id} data-trace-tag-measure>
                                <UserTagChip tag={tag} />
                            </span>
                        ))}
                        {selectedTags.map((_, index) => {
                            const hiddenCount = index + 1;
                            return (
                                <span
                                    key={hiddenCount}
                                    data-trace-tag-overflow={hiddenCount}
                                    className="rounded-full border border-border px-1.5 py-0.5 text-xs tabular-nums text-foreground-muted"
                                >
                                    +{hiddenCount}
                                </span>
                            );
                        })}
                    </span>
                </>
            )}
        </button>
    );

    return <>
        {trigger}
        <div
            id={popoverId}
            ref={contentRef}
            popover="auto"
            role="dialog"
            aria-labelledby={headingId}
            className="fixed m-0 w-[30rem] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-md border border-card-border bg-card p-3 text-card-foreground shadow-sm outline-none"
            onClick={event => event.stopPropagation()}
            onToggle={event => setOpen(event.newState === 'open')}
        >
            {open && <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <span id={headingId} className="text-sm font-semibold text-foreground">{t('tracePage.editTags')}</span>
                    <div className="flex items-center gap-1">
                        <span className="text-xs text-foreground-muted tabular-nums">{selectedTags.length}</span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            aria-label={t('common.close')}
                            onClick={() => contentRef.current?.hidePopover()}
                        >
                            <XIcon className="size-3.5" aria-hidden />
                        </Button>
                    </div>
                </div>
                <TagPickerGroup
                    title={t('observation.trace-tag-editor.version')}
                    tags={versionTags}
                    selectedIds={selectedIds}
                    busy={busy}
                    onToggle={toggleTag}
                />
                <TagPickerGroup
                    title={t('observation.trace-tag-editor.business')}
                    tags={businessTags}
                    selectedIds={selectedIds}
                    busy={busy}
                    onToggle={toggleTag}
                />
                {error !== undefined && <p role="alert" className="text-xs text-error">{errorMessage(error)}</p>}
                <div className="border-t border-border pt-3 space-y-2">
                    <div className="flex items-center gap-2">
                        <select
                            value={newKind}
                            aria-label={t('observation.trace-tag-editor.label-type')}
                            disabled={busy}
                            onChange={ev => setNewKind(ev.target.value as TagKind)}
                            className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus:ring-1 focus:ring-ring"
                        >
                            <option value="business">{t('observation.trace-tag-editor.business')}</option>
                            <option value="version">{t('observation.trace-tag-editor.version')}</option>
                        </select>
                        <input
                            type="color"
                            value={newColor}
                            disabled={busy}
                            onChange={ev => setNewColor(ev.target.value)}
                            className="size-8 rounded border border-input bg-background p-0.5"
                            aria-label={t('tracePage.tagColor')}
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <Input
                            value={newName}
                            maxLength={120}
                            disabled={busy}
                            onChange={ev => setNewName(ev.target.value)}
                            onKeyDown={ev => { if (ev.key === 'Enter') { ev.preventDefault(); void createAndAttachTag(); } }}
                            placeholder={t('tracePage.newTagPlaceholder')}
                            className="h-8 text-sm"
                        />
                        <Button
                            type="button"
                            size="sm"
                            className="h-8 px-2"
                            disabled={busy || !newName.trim()}
                            onClick={() => void createAndAttachTag()}
                        >
                            <Plus className="size-3.5" aria-hidden />
                            {t('tracePage.createTag')}
                        </Button>
                    </div>
                </div>
            </div>}
        </div>
    </>;
}

function TagPickerGroup({
    title,
    tags,
    selectedIds,
    busy,
    onToggle,
}: {
    title: string;
    tags: readonly ExecutionTag[];
    selectedIds: Set<string>;
    busy: boolean;
    onToggle: (tag: ExecutionTag) => void;
}) {
    const { t, localeTag } = useI18n();
    const clusters = clusterTraceTagsByPrefix(tags, localeTag);
    const ungroupedLabel = t('observation.version-management.ungrouped');
    return (
        <div className="space-y-1.5">
            <div className="text-xs font-medium text-foreground-muted">{title}</div>
            {tags.length === 0 ? (
                <p className="text-xs text-foreground-muted">{t('tracePage.noTagsAvailable')}</p>
            ) : (
                <div className="max-h-48 space-y-2 overflow-auto overscroll-contain pr-1">
                    {clusters.map(cluster => (
                        <div
                            key={cluster.key}
                            className="flex items-start gap-2"
                        >
                            <div
                                className="w-fit max-w-[40%] shrink-0 truncate rounded-sm bg-background-secondary px-2 py-1.5 text-xs font-medium text-foreground-secondary"
                                title={cluster.prefix || ungroupedLabel}
                            >
                                {cluster.prefix || ungroupedLabel}
                            </div>
                            <div className="flex min-w-0 flex-wrap gap-1.5">
                                {cluster.tags.map(tag => {
                                    const selected = selectedIds.has(tag.id);
                                    return (
                                        <button
                                            key={tag.id}
                                            type="button"
                                            aria-pressed={selected}
                                            disabled={busy}
                                            onClick={() => onToggle(tag)}
                                            className={cn(
                                                'inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full border border-border px-2 py-1 text-left text-xs text-foreground transition-colors hover:bg-background-secondary disabled:opacity-60',
                                                selected && 'border-primary-border bg-primary-subtle text-primary',
                                            )}
                                            title={tag.name}
                                        >
                                            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} aria-hidden />
                                            <span className="max-w-44 truncate">{tag.name}</span>
                                            {selected && <Check className="size-3.5 shrink-0" aria-hidden />}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

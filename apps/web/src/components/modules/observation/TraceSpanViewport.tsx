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

import React, { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDown } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createSpanScrollController, captureSpanScrollAnchor, spanScrollAnchorDelta, type SpanScrollAnchor } from '@/lib/modules/observation/trace-span-scroll';

export interface TraceSpanViewportHandle {
    pauseFollowing: () => void;
    captureAnchor: (preferredKey?: string | null) => void;
    scrollToSpan: (spanId: string, center?: boolean) => void;
}

export const TraceSpanViewport = forwardRef<TraceSpanViewportHandle, {
    initialScroll?: number;
    rememberScroll?: (offset: number) => void;
    navigationKey: unknown;
    contentKeys: ReadonlyArray<string>;
    revision?: string;
    onLoadMore?: () => void;
    onFollowingLatest?: () => void;
    children: React.ReactNode;
}>(function TraceSpanViewport({ initialScroll, rememberScroll, navigationKey, contentKeys, revision, onLoadMore, onFollowingLatest, children }, ref) {
    const { t } = useI18n();
    const viewportRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLOListElement>(null);
    const content = useRef({ keys: contentKeys, revision });
    const pendingAnchorRef = useRef<SpanScrollAnchor | null>(null);
    const touchY = useRef<number | undefined>(undefined);
    const [scroll] = useState(() => createSpanScrollController(() => viewportRef.current));
    const { following, hasNewContent } = useSyncExternalStore(scroll.subscribe, scroll.getSnapshot, scroll.getSnapshot);
    const refreshContent = useCallback(() => scroll.refresh(content.current.keys, content.current.revision), [scroll]);
    useLayoutEffect(() => { content.current = { keys: contentKeys, revision }; }, [contentKeys, revision]);
    useLayoutEffect(() => { if (following) onFollowingLatest?.(); }, [following, onFollowingLatest]);
    const scrollRows = useCallback(() => Array.from(
        contentRef.current?.querySelectorAll('[data-span-key]') ?? [], element => {
            const rect = element.getBoundingClientRect();
            return { key: element.getAttribute('data-span-key') || '', top: rect.top, bottom: rect.bottom };
        },
    ), []);
    const captureAnchor = useCallback((preferredKey?: string | null) => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        scroll.pauseFollowing();
        pendingAnchorRef.current = captureSpanScrollAnchor(viewport.getBoundingClientRect(), scrollRows(), preferredKey);
    }, [scroll, scrollRows]);
    const pauseFollowing = useCallback(() => { pendingAnchorRef.current = null; scroll.pauseFollowing(); }, [scroll]);
    const scrollToSpan = useCallback((spanId: string, center = false) => {
        const viewport = viewportRef.current;
        const row = document.getElementById('trace-span-' + spanId);
        if (!viewport || !row || !viewport.contains(row)) return;
        pauseFollowing();
        const target = row.getBoundingClientRect();
        const bounds = viewport.getBoundingClientRect();
        if (center || target.top < bounds.top || target.bottom > bounds.bottom) {
            viewport.scrollTop += target.top - bounds.top - (viewport.clientHeight - row.offsetHeight) / 2;
        }
    }, [pauseFollowing]);
    const userScroll = (upward: boolean) => {
        pendingAnchorRef.current = null;
        scroll.userScroll(upward, onLoadMore);
    };
    useImperativeHandle(ref, () => ({ pauseFollowing, captureAnchor, scrollToSpan }), [pauseFollowing, captureAnchor, scrollToSpan]);

    useLayoutEffect(() => {
        scroll.resetView(content.current.keys);
        const anchor = pendingAnchorRef.current;
        pendingAnchorRef.current = null;
        const viewport = viewportRef.current;
        if (anchor && viewport) {
            const delta = spanScrollAnchorDelta(anchor, viewport.getBoundingClientRect().top, scrollRows());
            if (delta !== null) viewport.scrollTop += delta;
        }
    }, [navigationKey, scroll, scrollRows]);

    useLayoutEffect(() => { refreshContent(); }, [contentKeys, revision, refreshContent]);

    useLayoutEffect(() => {
        const element = viewportRef.current;
        if (!rememberScroll || !element) return;
        if (initialScroll !== undefined) {
            scroll.pauseFollowing();
            element.scrollTop = initialScroll;
        }
        return () => rememberScroll(element.scrollTop);
    }, [scroll, rememberScroll, initialScroll]);

    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        const content = contentRef.current;
        if (!viewport || !content) return;
        let frame: number | null = null;
        const schedule = () => {
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                refreshContent();
            });
        };
        refreshContent();
        viewport.addEventListener('scrollend', scroll.endUserScroll);
        const mutationObserver = new MutationObserver(schedule);
        mutationObserver.observe(content, { childList: true, subtree: true });
        const resizeObserver = new ResizeObserver(schedule);
        resizeObserver.observe(content);
        resizeObserver.observe(viewport);
        return () => {
            viewport.removeEventListener('scrollend', scroll.endUserScroll);
            mutationObserver.disconnect();
            resizeObserver.disconnect();
            if (frame !== null) cancelAnimationFrame(frame);
        };
    }, [scroll, refreshContent]);

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div
                ref={viewportRef}
                role="tree"
                aria-label={t('traceTree.spanList')}
                tabIndex={0}
                onScroll={event => {
                    rememberScroll?.(event.currentTarget.scrollTop);
                    scroll.onScroll(onLoadMore);
                }}
                onWheel={event => { if (!event.ctrlKey && event.deltaY !== 0) userScroll(event.deltaY < 0); }}
                onTouchStart={event => { touchY.current = event.touches.length === 1 ? event.touches[0].clientY : undefined; }}
                onTouchMove={event => {
                    if (event.touches.length !== 1 || touchY.current === undefined) return;
                    const nextY = event.touches[0].clientY;
                    if (nextY !== touchY.current) userScroll(nextY > touchY.current);
                    touchY.current = nextY;
                }}
                onPointerDown={event => {
                    if (event.pointerType === 'mouse' && event.target === event.currentTarget) scroll.userScroll();
                }}
                onKeyDown={event => {
                    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
                        (event.key === ' ' && event.target !== event.currentTarget)) return;
                    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
                        userScroll(['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey));
                    }
                }}
                className="max-h-[48dvh] min-h-0 flex-1 overflow-y-auto overflow-x-auto overscroll-contain py-1 focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-ring lg:max-h-none"
            >
                <ol ref={contentRef} role="presentation">{children}</ol>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-card px-3 py-1">
                <span role="status" aria-live="polite" className="text-xs text-foreground-muted">
                    {following ? t('traceTree.followingLatest') : hasNewContent ? t('traceTree.newContent') : ''}
                </span>
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    title={onLoadMore ? t('traceTree.jumpToLoadedBottomHint') : undefined}
                    onClick={() => { pendingAnchorRef.current = null; refreshContent(); scroll.jumpToBottom(); }}
                >
                    <ArrowDown className="size-3.5" aria-hidden />
                    {t('traceTree.jumpToBottom')}
                </Button>
            </div>
        </div>
    );
});

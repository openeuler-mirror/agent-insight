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

import { Brain as BrainIcon, ChevronRight, MessageSquare as MessageIcon, Wrench as WrenchIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { TraceModelEvent, TraceModelMessage } from '@/lib/modules/observation/trace-model-event';
import { TRACE_DISCLOSURE_PREVIEW_CHARS, truncateForPreview } from '@/lib/modules/observation/trace-text-preview';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { cn } from '@/lib/shared/utils';
import { TraceContentModal, TracePayload, TraceSectionTitle } from './TracePayload';
import { TraceInferenceButton } from './TraceInferenceAnalysis';
import { SPAN_KIND_CLASSES } from './TraceLegacyRows';

const PREVIEW_CHARS = 300;

function KindBadge() {
    return <span className={cn('inline-flex h-4 shrink-0 items-center justify-center whitespace-nowrap rounded-sm border px-1 text-[10px] font-bold uppercase tracking-wider', SPAN_KIND_CLASSES.llm.chip)}>LLM</span>;
}

function DisclosureBar({ icon, label, sub, meta, text, tone = 'normal', defaultOpen, modalTitle }: {
    icon: ReactNode;
    label: string;
    /** Optional muted secondary text after the label (e.g. tool args), truncated. */
    sub?: string;
    meta?: string;
    text: string;
    /** 'muted' dims the body (reasoning); 'normal' keeps full contrast (content). */
    tone?: 'normal' | 'muted';
    defaultOpen?: boolean;
    modalTitle: string;
}) {
    const { t, localeTag } = useI18n();
    const [open, setOpen] = useState(!!defaultOpen);
    const [showModal, setShowModal] = useState(false);
    const trimmed = text.trim();
    if (!trimmed) return null;
    const isLong = trimmed.length > PREVIEW_CHARS;
    const inline = truncateForPreview(trimmed, TRACE_DISCLOSURE_PREVIEW_CHARS);

    return (
        <div className="border-b border-border last:border-b-0">
            <button
                type="button"
                aria-expanded={open} onClick={() => setOpen(v => !v)}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-foreground-secondary hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                {icon}
                <span className="text-xs font-semibold shrink-0">{label}</span>
                {sub && <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-normal text-foreground-muted">{sub}</span>}
                {meta && <span className={cn('text-[10px] text-foreground-muted tabular-nums shrink-0', !sub && 'ml-auto')}>{meta}</span>}
                <ChevronRight className={cn('size-3.5 text-foreground-muted transition-transform shrink-0', !meta && !sub && 'ml-auto', open && 'rotate-90')} />
            </button>
            {open && (
                <div className="bg-transparent">
                    {/* L5 "Block content" — indented further under its block header; bg
                     *  is transparent so it inherits the expanded message's tint. */}
                    <div className={cn('max-h-[260px] overflow-auto py-2 pl-10 pr-3 text-xs leading-6 whitespace-pre-wrap break-words', tone === 'muted' ? 'text-foreground-secondary' : 'text-foreground')}>
                        {inline.text}
                    </div>
                    {inline.truncated && <p className="px-3 pb-1.5 pl-10 text-[10px] text-foreground-muted">
                        {t('traceTree.previewTruncated', { n: inline.totalChars.toLocaleString(localeTag) })}
                    </p>}
                    {isLong && (
                        <div className="border-t border-border px-3 py-1.5 text-right">
                            <Button variant="ghost" size="sm" onClick={() => setShowModal(true)} className="h-6 px-2 text-xs">
                                {t('traceTree.viewAll')}
                            </Button>
                        </div>
                    )}
                </div>
            )}
            {showModal && (
                <TraceContentModal title={modalTitle} raw={trimmed} onClose={() => setShowModal(false)} />
            )}
        </div>
    );
}

/** Reasoning ("thinking") block of an assistant turn, styled as a collapsed
 *  "Thought for Ns" disclosure (ChatGPT / o1 convention): content stays
 *  primary, the chain-of-thought is one click away. */
function ThinkingBlock({ text, tokens, durationLabel, modalTitle }: {
    text: string;
    /** Reasoning token count, if known — shown in the summary line. */
    tokens?: number;
    /** e.g. "27.5s" — when present the line reads "Thought for 27.5s". */
    durationLabel?: string;
    modalTitle: string;
}) {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const { t, localeTag } = useI18n();
    const summaryLabel = durationLabel ? t('traceLlm.thoughtFor', { duration: durationLabel }) : t('traceLlm.thought');
    const meta = [
        tokens && tokens > 0 ? t('traceLlm.tokenCount', { n: tokens.toLocaleString(localeTag) }) : '',
        t('traceTree.chars', { n: trimmed.length.toLocaleString(localeTag) }),
    ].filter(Boolean).join(' · ');
    return (
        <DisclosureBar
            icon={<BrainIcon className="size-3.5 text-primary shrink-0" aria-hidden />}
            label={summaryLabel}
            meta={meta}
            text={text}
            tone="muted"
            modalTitle={modalTitle}
        />
    );
}

/** A single tool call shown as a badge (matching the span-type tool chip). Click
 *  opens its input + result in a modal. */
function ToolBadge({ call, modalTitle }: {
    call: NonNullable<TraceModelMessage['toolCalls']>[number];
    modalTitle: string;
}) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const raw = [
        `Input:\n${(call.args || '').trim() || t('traceLlm.noToolInput')}`,
        `Output:\n${(call.output || '').trim() || t('traceLlm.noToolResult')}`,
    ].join('\n\n———\n\n');
    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                title={call.args?.trim().slice(0, 100) || call.name}
                className={cn(
                    'inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded-sm border cursor-pointer hover:opacity-80',
                    SPAN_KIND_CLASSES.tool.chip,
                )}
            >
                {call.name}
            </button>
            {open && <TraceContentModal title={`${modalTitle} · ${call.name}`} raw={raw} onClose={() => setOpen(false)} />}
        </>
    );
}

/** "Tool calls" as ONE collapsible bar at the same level as Thought / Response.
 *  Expanding reveals the individual tool calls as badges (click a badge for its
 *  input + result). */
function ToolCallList({ calls, modalTitle }: {
    calls: NonNullable<TraceModelMessage['toolCalls']>;
    modalTitle: string;
}) {
    const [open, setOpen] = useState(false);
    return (
        <div className="border-b border-border last:border-b-0">
            <button
                type="button"
                aria-expanded={open} onClick={() => setOpen(v => !v)}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-foreground-secondary hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <WrenchIcon className="size-3.5 text-foreground-muted shrink-0" aria-hidden />
                <span className="text-xs font-semibold">Tool calls</span>
                <span className="ml-auto text-[10px] text-foreground-muted tabular-nums shrink-0">{calls.length}</span>
                <ChevronRight className={cn('size-3.5 text-foreground-muted transition-transform shrink-0', open && 'rotate-90')} />
            </button>
            {open && (
                <div className="flex flex-wrap gap-1 bg-transparent py-2 pl-10 pr-3">
                    {calls.map((c, i) => (
                        <ToolBadge key={i} call={c} modalTitle={modalTitle} />
                    ))}
                </div>
            )}
        </div>
    );
}

function SnapshotMessageRow({
    message,
    defaultExpanded,
    modalTitle,
}: {
    message: TraceModelMessage;
    defaultExpanded?: boolean;
    modalTitle: string;
}) {
    const { t, localeTag } = useI18n();
    const trimmed = (message.content || '').trim();
    const reasoning = (message.reasoning || '').trim();
    const toolCalls = message.toolCalls || [];
    const hasToolCalls = toolCalls.length > 0;
    const toolsFirst = message.toolsFirst && hasToolCalls && !!trimmed;
    const hasBody = !!(trimmed || reasoning || hasToolCalls);
    const [expanded, setExpanded] = useState(!!defaultExpanded);
    const [showModal, setShowModal] = useState(false);
    // Preview the content if present, else the thinking, else the tool calls —
    // never blank when the turn did something (a tool-only turn has empty content).
    const previewSource = trimmed || reasoning
        || (hasToolCalls ? `${t('traceLlm.toolCount', { n: toolCalls.length })}: ${toolCalls.slice(0, 3).map(c => c.name).join(', ')}` : '');
    const firstLine = truncateForPreview(previewSource, PREVIEW_CHARS).text.split('\n', 1)[0];
    const isLong = trimmed.length > PREVIEW_CHARS;
    const inline = truncateForPreview(trimmed, TRACE_DISCLOSURE_PREVIEW_CHARS);
    // Assistant turns render content as a "Response" disclosure bar matching the
    // "Thought" bar; system/user messages keep their plain inline content.
    const isAssistant = message.role === 'assistant';
    // When the row opens by default (current-turn output / latest context turn),
    // open the Response bar too so the answer is visible without an extra click.
    const responseDefaultOpen = !!defaultExpanded;
    const roleLabel = message.role === 'compaction' ? 'summary' : message.role;
    // 结构化标题：调用方给到「Input · History」，这里补上「第几条 + 角色」，块级弹窗再往后接 thinking / response / 工具名
    const rowTitle = `${modalTitle} · #${message.position} ${roleLabel}`;
    const roleClasses = message.role === 'compaction'
        ? 'border-warning-border bg-warning-subtle text-warning'
        : message.role === 'system'
            ? SPAN_KIND_CLASSES.llm.chip
            : message.role === 'assistant'
                ? SPAN_KIND_CLASSES.agent.chip
                : message.role === 'user'
                    ? SPAN_KIND_CLASSES.user.chip
                    : 'border-border bg-background-secondary text-foreground-muted';

    return (
        <>
            {/* L3 "Message" — highlighted (tinted bg + left accent) while expanded so its parts read as a unit */}
            <div className={cn('border-t border-border first:border-t-0', expanded ? 'bg-primary-subtle border-l-2 border-l-primary' : 'bg-card')}>
                <button
                    type="button"
                    aria-expanded={hasBody ? expanded : undefined} onClick={() => hasBody && setExpanded(v => !v)}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-background-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <span className={cn('inline-flex min-w-[70px] justify-center rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider', roleClasses)}>
                        {roleLabel}
                    </span>
                    <span className="text-xs text-foreground-muted font-mono tabular-nums">#{message.position}</span>
                    <span className="flex-1 min-w-0 truncate text-xs text-foreground-muted">
                        {hasBody ? firstLine : t('traceTree.empty')}
                    </span>
                    {reasoning && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-primary shrink-0" title={t('traceLlm.containsThought')}>
                            <BrainIcon className="size-3" aria-hidden />
                        </span>
                    )}
                    {hasBody && <ChevronRight className={cn('size-3 text-foreground-muted transition-transform', expanded && 'rotate-90')} />}
                </button>
                {/* L4 "Block"s (Thought / Response / Tool calls) — indented under the message */}
                {expanded && hasBody && (
                    <div className="border-t border-border bg-transparent pl-3">
                        {reasoning && (
                            <ThinkingBlock
                                text={reasoning}
                                tokens={message.reasoningTokens}
                                durationLabel={message.reasoningDurationMs === undefined ? undefined : formatDurationMs(message.reasoningDurationMs, localeTag)}
                                modalTitle={`${rowTitle} · thinking`}
                            />
                        )}
                        {toolsFirst && <ToolCallList calls={toolCalls} modalTitle={rowTitle} />}
                        {trimmed ? (
                            isAssistant ? (
                                <DisclosureBar
                                    icon={<MessageIcon className="size-3.5 text-foreground-muted shrink-0" aria-hidden />}
                                    label="Response"
                                    meta={t('traceTree.chars', { n: trimmed.length.toLocaleString(localeTag) })}
                                    text={trimmed}
                                    tone="normal"
                                    defaultOpen={responseDefaultOpen}
                                    modalTitle={`${rowTitle} · response`}
                                />
                            ) : (
                                <>
                                    <div className="border-t border-border first:border-t-0 max-h-[280px] overflow-auto px-3 py-2 text-xs leading-6 text-foreground whitespace-pre-wrap break-words">
                                        {inline.text}
                                    </div>
                                    {isLong && (
                                        <div className="border-t border-border px-3 py-1.5 text-right text-[10px] text-foreground-muted">
                                            {inline.truncated && <span className="mr-2">
                                                {t('traceLlm.messageTruncated', { n: inline.totalChars.toLocaleString(localeTag) })}
                                            </span>}
                                            <Button variant="ghost" size="sm" onClick={() => setShowModal(true)} className="h-6 px-2 text-xs">
                                                {t('traceTree.viewAll')}
                                            </Button>
                                        </div>
                                    )}
                                </>
                            )
                        ) : null}
                        {hasToolCalls && !toolsFirst && (
                            <ToolCallList calls={toolCalls} modalTitle={rowTitle} />
                        )}
                        {!trimmed && !hasToolCalls && reasoning ? (
                            <div className="border-t border-border px-3 py-2 text-xs text-foreground-muted">
                                {t('traceLlm.onlyThought')}
                            </div>
                        ) : null}
                    </div>
                )}
            </div>
            {showModal && (
                <TraceContentModal title={rowTitle} raw={trimmed} onClose={() => setShowModal(false)} />
            )}
        </>
    );
}

/** L2 "Group" — a collapsible group of messages, used for "History" and "Current
 *  input" inside the Input section. History is collapsed by default; Current input
 *  opens by default (and expands its latest message). */
function FoldedMessagesBlock({
    messages,
    modalTitle,
    label = 'History',
    subtitle,
    defaultOpen = false,
    expandLast = false,
}: {
    messages: TraceModelMessage[];
    modalTitle: string;
    label?: string;
    subtitle?: string;
    defaultOpen?: boolean;
    expandLast?: boolean;
}) {
    const { t } = useI18n();
    const [expanded, setExpanded] = useState(defaultOpen);
    const [showModal, setShowModal] = useState(false);
    // 弹窗标题只走「区块 · 分组 · 第几条」这条结构路径，不带正文首句 ——
    // 正文首句当标题会被读成「这个弹窗讲的是这句话」，而它其实是整组消息。
    const groupTitle = `${modalTitle} · ${label}`;

    return (
        <>
            <div className="border-t border-border first:border-t-0 bg-background-secondary">
                <button
                    type="button"
                    aria-expanded={expanded} onClick={() => setExpanded(v => !v)}
                    className="w-full flex items-center gap-2 px-2 py-2 text-left hover:bg-background-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <span className="text-sm font-semibold text-foreground">{label}</span>
                    <span className="text-xs text-foreground-muted tabular-nums">{t('traceLlm.messages', { n: messages.length })}</span>
                    {subtitle && <span className="text-[10px] text-foreground-muted">{subtitle}</span>}
                    <ChevronRight className={cn('ml-auto size-4 text-foreground-muted transition-transform shrink-0', expanded && 'rotate-90')} />
                </button>
                {expanded && (
                    <div className="border-t border-border bg-card">
                        {messages.map((message, index) => (
                            <SnapshotMessageRow
                                key={`${message.role}-${message.position}-${index}`}
                                message={message}
                                defaultExpanded={expandLast && index === messages.length - 1}
                                modalTitle={groupTitle}
                            />
                        ))}
                        <div className="border-t border-border px-3 py-1.5 text-right">
                            <Button variant="ghost" size="sm" onClick={() => setShowModal(true)} className="h-6 px-2 text-xs">
                                {t('traceLlm.viewMerged')}
                            </Button>
                        </div>
                    </div>
                )}
            </div>
            {showModal && (
                <TraceContentModal title={groupTitle}
                    raw={messages.map(m => `#${m.position} [${m.role}]\n${m.content}`).join('\n\n---\n\n')}
                    onClose={() => setShowModal(false)} />
            )}
        </>
    );
}

/** L1 "Section" (Input / Output) — flat "Trace / Span Snapshot" heading style: a
 *  SectionTitle-style label (uppercase, muted) that toggles, with the content in a
 *  light bordered box below — no card header bar. */
function SnapshotSection({ label, count, subtitle, defaultOpen = true, children }: {
    label: string;
    count?: number;
    subtitle?: string;
    defaultOpen?: boolean;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <div>
            <button
                type="button"
                aria-expanded={open} onClick={() => setOpen(v => !v)}
                className="mb-1.5 flex w-full items-center gap-1.5 text-left text-foreground-muted hover:text-foreground focus-visible:outline-none"
            >
                <span className="text-[0.625rem] font-semibold uppercase tracking-[0.06em]">{label}</span>
                {count != null && <span className="text-[0.625rem] tabular-nums">{count}</span>}
                {/* chevron hugs the label (not pushed to the far right) */}
                <ChevronRight className={cn('size-3 transition-transform shrink-0', open && 'rotate-90')} />
                {subtitle && <span className="ml-1 text-[0.625rem] normal-case">{subtitle}</span>}
            </button>
            {open && (
                <div className="overflow-hidden rounded-md border border-border bg-card">
                    {children}
                </div>
            )}
        </div>
    );
}


function HierarchicalSpanSnapshot({ event }: { event: TraceModelEvent }) {
    const { t } = useI18n();
    const { history, currentInput, output, ordinal, agentName, eventIndex } = event;
    if (event.evaluatorTimingOnly) {
        return <p className="rounded-md border border-border px-3 py-2 text-xs text-foreground-muted">
            {t('traceLlm.evaluatorTimingOnly')}
        </p>;
    }
    const system = history.some(message => message.role === 'system');
    const prior = history.some(message => message.role !== 'system');
    const historySubtitle = prior
        ? t(system ? 'traceLlm.historyWithSystem' : 'traceLlm.historyContext')
        : t(ordinal === 1 ? 'traceLlm.historySystemFirst' : 'traceLlm.historySystemOnly');
    const emptyHistoryHint = event.inputSource === 'messages'
        ? t(ordinal === 1 ? 'traceLlm.emptyHistoryFirst' : 'traceLlm.emptyHistoryOther')
        : event.inputSource === 'text' ? t('traceLlm.capturedInputOnly') : undefined;
    return (
        <div className="flex flex-col gap-3">
            <div>
                <TraceSectionTitle>{t('traceLlm.thisCall')}</TraceSectionTitle>
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background-secondary px-2.5 py-2">
                    <KindBadge />
                    <span className="text-sm font-semibold text-foreground">{t('traceLlm.callOrdinal', { n: ordinal })}</span>
                    {agentName && <>
                        <span className="text-xs text-foreground-muted">{t('traceLlm.fromAgent')}</span>
                        <span className="rounded-sm border border-border bg-card px-1.5 py-0.5 text-xs font-medium text-foreground">{agentName}</span>
                    </>}
                    {eventIndex !== undefined && <span className="ml-auto text-xs text-foreground-muted">event #{eventIndex}</span>}
                </div>
            </div>

            <SnapshotSection label="Input" count={history.length + currentInput.length} defaultOpen>
                {event.inputSource === 'trace' && (
                    <p className="border-t border-border px-3 py-2 text-xs text-foreground-muted">{t('traceLlm.reconstructedInput')}</p>
                )}
                {history.length > 0 ? (
                    <FoldedMessagesBlock messages={history} label="History" subtitle={historySubtitle} modalTitle="Input" />
                ) : currentInput.length > 0 && emptyHistoryHint ? (
                    <div className="border-t border-border px-3 py-2 text-xs text-foreground-muted first:border-t-0">{emptyHistoryHint}</div>
                ) : null}
                {currentInput.length > 0 ? (
                    <FoldedMessagesBlock messages={currentInput} label={t('traceLlm.currentInput')}
                        subtitle={event.inputSource === 'messages' ? t('traceLlm.currentInputNote') : undefined} modalTitle="Input" defaultOpen />
                ) : (
                    <div className="border-t border-border px-3 py-2 text-xs text-foreground-muted first:border-t-0">
                        {t(history.length ? 'traceLlm.noNewInput' : 'traceLlm.noInput')}
                    </div>
                )}
            </SnapshotSection>

            <SnapshotSection label="Output" count={output ? 1 : 0} defaultOpen>
                {output ? <SnapshotMessageRow message={output} modalTitle="Output" />
                    : <div className="px-3 py-2 text-xs text-foreground-muted">{t('traceLlm.noOutput')}</div>}
            </SnapshotSection>
        </div>
    );
}

export function TraceLlmEventBody({ event }: { event: TraceModelEvent }) {
    const { t, localeTag } = useI18n();
    const { model: modelId, provider, temperature, maxTokens, topP, frequencyPenalty: freqPenalty,
        presencePenalty: presPenalty, finishReason, latencyMs: callLatencyMs } = event;
    const exactTokens = (value: number) => value.toLocaleString(localeTag);
    const usage = event.usage;
    const hasUsage = usage && (usage.total || usage.input || usage.output);

    const hasParams = modelId || provider || temperature != null || maxTokens != null
        || topP != null || freqPenalty != null || presPenalty != null || hasUsage || finishReason || callLatencyMs != null;

    return (
        <>
            {event.inferenceCalls?.length ? <div>
                <TraceInferenceButton source={{ scope: 'model', calls: event.inferenceCalls }} />
            </div> : null}
            {/* Compact meta row: model + params + token counts */}
            {hasParams && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.375rem', padding: '0.375rem 0.625rem', background: 'var(--background-secondary)', border: '1px solid var(--border)', borderRadius: 6 }}>
                    {/* Row 1: model identity */}
                    {(modelId || provider) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.375rem 1rem', alignItems: 'baseline' }}>
                            {modelId && (
                                <span style={{ fontSize: '0.6875rem', fontWeight: 600, color: 'var(--foreground)' }}>{modelId}</span>
                            )}
                            {provider && (
                                <span style={{ fontSize: '0.625rem', color: 'var(--foreground-muted)' }}>{provider}</span>
                            )}
                        </div>
                    )}
                    {/* Row 2: request parameters */}
                    {(temperature != null || maxTokens != null || topP != null || freqPenalty != null || presPenalty != null) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem 1rem', alignItems: 'baseline' }}>
                            {temperature != null && (
                                <LLMParam label="temperature" value={temperature} />
                            )}
                            {maxTokens != null && (
                                <LLMParam label="max_tokens" value={maxTokens.toLocaleString(localeTag)} />
                            )}
                            {topP != null && (
                                <LLMParam label="top_p" value={topP} />
                            )}
                            {freqPenalty != null && (
                                <LLMParam label="freq_penalty" value={freqPenalty} />
                            )}
                            {presPenalty != null && (
                                <LLMParam label="pres_penalty" value={presPenalty} />
                            )}
                        </div>
                    )}
                    {/* Row 3: usage + latency + finish_reason */}
                    {(hasUsage || finishReason || callLatencyMs != null) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem 1rem', alignItems: 'baseline' }}>
                            {hasUsage && (
                                <span style={{ fontSize: '0.625rem', color: 'var(--foreground-muted)' }}>
                                    {usage!.input != null && usage!.input > 0 && <span>in <b style={{ color: 'var(--foreground)' }}>{exactTokens(usage!.input)}</b> </span>}
                                    {usage!.output != null && usage!.output > 0 && <span>out <b style={{ color: 'var(--primary)' }}>{exactTokens(usage!.output)}</b> </span>}
                                    {usage!.cacheRead != null && usage!.cacheRead > 0 && <span>cache <b style={{ color: 'var(--success)' }}>{exactTokens(usage!.cacheRead)}</b> </span>}
                                    {usage!.reasoning != null && usage!.reasoning > 0 && <span>think <b style={{ color: 'var(--foreground-secondary)' }}>{exactTokens(usage!.reasoning)}</b> </span>}
                                    {usage!.total != null && usage!.total > 0 && <span>total <b style={{ color: 'var(--foreground)', fontWeight: 700 }}>{exactTokens(usage!.total)}</b></span>}
                                </span>
                            )}
                            {callLatencyMs != null && (
                                <LLMParam label="latency" value={callLatencyMs < 1000 ? `${callLatencyMs}ms` : `${(callLatencyMs / 1000).toFixed(2)}s`} />
                            )}
                            {finishReason && (
                                <LLMParam label="finish" value={finishReason} />
                            )}
                        </div>
                    )}
                </div>
            )}

            <HierarchicalSpanSnapshot event={event} />

            {event.compacted && event.compacted.raw && event.compacted.count > 0 && (
                <details className="rounded-md border border-border bg-background-secondary p-3">
                    <summary className="cursor-pointer text-xs font-semibold text-foreground-secondary">{t('traceLlm.compacted')} ({event.compacted.count})</summary>
                    <p className="my-2 text-xs text-foreground-muted">{t('traceLlm.compactedNote')}</p>
                    <TracePayload title={t('traceLlm.originalHistory')} value={event.compacted.raw} modalTitle={t('traceLlm.originalHistoryTitle')} />
                </details>
            )}

        </>
    );
}

function LLMParam({ label, value }: { label: string; value: string | number }) {
    return (
        <span style={{ fontSize: '0.625rem', color: 'var(--foreground-muted)' }}>
            {label}: <span style={{ color: 'var(--foreground)', fontWeight: 500 }}>{value}</span>
        </span>
    );
}

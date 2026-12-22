'use client';

import { createElement, useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useI18n } from '@/i18n/provider';
import { MessageSquare } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import type { SkillFileReference } from '@/lib/modules/optimization/skill-file-references';

type SkillFrontmatter = { name?: string; description?: string; body: string; lineOffset: number };

// SKILL.md 顶部固定是 `---\nname: ...\ndescription: ...\n---`，ReactMarkdown 不带
// frontmatter 插件时会把它渲染成 hr + setext-h2 + hr 三件套（YAML 体被吃成大标题），
// 视觉很糟。这里手动剥出 name/description，body 交给 ReactMarkdown，
// 上方用 skill-frontmatter-card 卡片单独呈现。逻辑与 skill-generator/page.tsx 对齐。
function parseSkillFrontmatter(content: string): SkillFrontmatter | null {
    if (!content.startsWith('---')) return null;
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (!match) return null;
    const fm = match[1];
    return {
        name: extractYamlScalar(fm, 'name'),
        description: extractYamlScalar(fm, 'description'),
        body: content.slice(match[0].length),
        lineOffset: match[0].split(/\r?\n/u).length - 1,
    };
}

// 兼容 3 种 YAML 形态：单行（含带引号）/ `>` 折叠块 / `|` 字面块。
function extractYamlScalar(fm: string, key: string): string | undefined {
    const lines = fm.split(/\r?\n/);
    const re = new RegExp(`^${key}:\\s*(.*)$`);
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(re);
        if (!m) continue;
        const raw = m[1].trim();
        if (raw === '>' || raw === '|' || raw === '') {
            const collected: string[] = [];
            for (let j = i + 1; j < lines.length; j++) {
                if (/^[A-Za-z_][\w-]*\s*:/.test(lines[j])) break;
                collected.push(lines[j].replace(/^\s+/, ''));
            }
            if (raw === '|') return collected.join('\n').replace(/\s+$/, '');
            return collected.filter(s => s.length > 0).join(' ');
        }
        return raw.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    }
    return undefined;
}

export function SkillFileIcon({ name }: { name: string }) {
    const isMd = name.endsWith('.md');
    const isPy = name.endsWith('.py');
    const isSh = name.endsWith('.sh');
    const color = isMd ? 'var(--primary)' : isPy ? 'var(--warning)' : isSh ? 'var(--success)' : 'var(--foreground-muted)';
    return (
        <svg
            width="13" height="13" viewBox="0 0 14 14"
            fill="none" stroke={color} strokeWidth="1.5"
            strokeLinecap="round" strokeLinejoin="round"
            style={{ flexShrink: 0 }}
            aria-hidden
        >
            <path d="M2 2h7l3 3v7H2V2z" />
            <path d="M9 2v3h3" />
            {isMd && <path d="M4 7h6M4 9.5h4" strokeWidth="1.2" />}
        </svg>
    );
}

function categorize(paths: string[]): Record<'main' | 'scripts' | 'references', string[]> {
    const cats = { main: [] as string[], scripts: [] as string[], references: [] as string[] };
    for (const p of paths) {
        const directories = p.split('/').slice(0, -1);
        if (directories.includes('references')) cats.references.push(p);
        else if (directories.includes('scripts')) cats.scripts.push(p);
        else cats.main.push(p);
    }
    return cats;
}

type MarkdownQuote = Pick<SkillFileReference, 'text' | 'start' | 'end'>;

function lineBlock(tag: string) {
    return function MarkdownLineBlock({ node, ...props }: ExtraProps & HTMLAttributes<HTMLElement>) {
        return createElement(tag, {
            ...props,
            'data-line-start': node?.position?.start.line,
            'data-line-end': node?.position?.end.line,
        });
    };
}

const markdownLines: Components = {
    h1: lineBlock('h1'), h2: lineBlock('h2'), h3: lineBlock('h3'), h4: lineBlock('h4'),
    h5: lineBlock('h5'), h6: lineBlock('h6'), p: lineBlock('p'), li: lineBlock('li'),
    blockquote: lineBlock('blockquote'), pre: lineBlock('pre'), tr: lineBlock('tr'),
};

function boundaryLine(node: Node, edge: 'start' | 'end', root: HTMLElement) {
    const element = node instanceof Element ? node : node.parentElement;
    const block = element?.closest('[data-line-start]');
    if (!block || !root.contains(block)) return undefined;
    const line = Number(block.getAttribute('data-line-' + edge));
    return Number.isSafeInteger(line) && line > 0 ? line : undefined;
}

export function SkillWorkspaceMarkdown({ content, onQuote }: { content: string; onQuote?: (quote: MarkdownQuote) => void }) {
    const { t } = useI18n();
    const root = useRef<HTMLDivElement>(null);
    const frontmatter = useMemo(() => parseSkillFrontmatter(content), [content]);
    const [selection, setSelection] = useState<MarkdownQuote & { top: number; left: number; source: string }>();
    const canQuote = Boolean(onQuote);
    const visibleSelection = onQuote && selection?.source === content ? selection : undefined;

    useEffect(() => { if (!canQuote) setSelection(undefined); }, [canQuote]);

    useEffect(() => {
        if (!visibleSelection) return;
        function clearInactiveSelection() {
            const selected = window.getSelection();
            if (!selected || selected.isCollapsed || !root.current?.contains(selected.anchorNode) ||
                !root.current.contains(selected.focusNode)) setSelection(undefined);
        }
        document.addEventListener('selectionchange', clearInactiveSelection);
        return () => document.removeEventListener('selectionchange', clearInactiveSelection);
    }, [visibleSelection]);

    function capture() {
        if (!onQuote || !root.current) return;
        const selected = window.getSelection();
        if (!selected || selected.isCollapsed || !selected.rangeCount) {
            setSelection(undefined);
            return;
        }
        const range = selected.getRangeAt(0);
        const text = selected.toString();
        const start = boundaryLine(range.startContainer, 'start', root.current);
        const end = boundaryLine(range.endContainer, 'end', root.current);
        if (!text.trim() || start === undefined || end === undefined) {
            setSelection(undefined);
            return;
        }
        const rects = range.getClientRects();
        const tail = rects[rects.length - 1] ?? range.getBoundingClientRect();
        const bounds = root.current.getBoundingClientRect();
        const offset = frontmatter?.lineOffset ?? 0;
        setSelection({
            source: content,
            text,
            start: start + offset,
            end: end + offset,
            left: Math.max(8, Math.min(tail.right - bounds.left + 4, bounds.width - 116)),
            top: tail.bottom - bounds.top + 5,
        });
    }

    return <div ref={root} className="skopt-fp-md relative" tabIndex={onQuote ? 0 : undefined}
        onPointerUp={event => {
            if (event.target instanceof Element && event.target.closest('.generator-add-quote')) return;
            capture();
        }}
        onKeyUp={event => { if (event.key === 'Escape') setSelection(undefined); else if (event.shiftKey) capture(); }}>
        {frontmatter && (frontmatter.name || frontmatter.description) && <div className="skopt-fp-frontmatter-card">
            <div className="skopt-fp-frontmatter-label">{t('optimization.parity.skillMetadata')}</div>
            {frontmatter.name && <div className="skopt-fp-frontmatter-name">{frontmatter.name}</div>}
            {frontmatter.description && <div className="skopt-fp-frontmatter-desc">{frontmatter.description}</div>}
        </div>}
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={onQuote ? markdownLines : undefined}>{frontmatter?.body ?? content}</ReactMarkdown>
        {visibleSelection && <Button type="button" size="sm" className="generator-add-quote absolute z-10"
            style={{ top: visibleSelection.top, left: visibleSelection.left }}
            onPointerDown={event => event.preventDefault()} onClick={() => {
                const { text, start, end } = visibleSelection;
                window.getSelection()?.removeAllRanges();
                onQuote?.({ text, start, end });
                setSelection(undefined);
            }}><MessageSquare className="size-3.5" aria-hidden />{t('optimization.skillGeneratorFiles.addToChat')}</Button>}
    </div>;
}

export function SkillWorkspaceExplorer({ paths, active, select, busy = false }: {
    paths: string[];
    active: string;
    select: (path: string) => void;
    busy?: boolean;
}) {
    const { t } = useI18n();
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const cats = useMemo(() => categorize(paths), [paths]);
    const categoryLabels = { main: t('optimization.parity.mainDocument'), scripts: 'SCRIPTS', references: 'REFERENCES' };

    function toggleCategory(cat: string) {
        setCollapsed(previous => {
            const next = new Set(previous);
            if (next.has(cat)) next.delete(cat);
            else next.add(cat);
            return next;
        });
    }

    return <div>
        {(['main', 'scripts', 'references'] as const).map(cat => {
            const list = cats[cat];
            if (!list.length) return null;
            const isCollapsed = collapsed.has(cat);
            return <div key={cat} className="skopt-fp-cat">
                <button type="button" aria-expanded={!isCollapsed} className={`skopt-fp-cat-head ${isCollapsed ? 'collapsed' : ''}`}
                    onClick={() => toggleCategory(cat)}>
                    <svg className="chev" width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                        <path d="M2 3l3 3 3-3" />
                    </svg>
                    <span className="label">{categoryLabels[cat]}</span>
                    <span className="count">{list.length}</span>
                </button>
                {!isCollapsed && <div className="skopt-fp-cat-children">
                    {list.map(path => <button type="button" disabled={busy} aria-pressed={active === path} key={path}
                        className={`skopt-fp-file ${active === path ? 'active' : ''}`} onClick={() => select(path)} title={path}>
                        <SkillFileIcon name={path} />
                        <span className="name">{path.split('/').pop()}</span>
                    </button>)}
                </div>}
            </div>;
        })}
    </div>;
}

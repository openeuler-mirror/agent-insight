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

import { useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeRenderer } from '@/components/observation/SmartViewer/renderers/CodeRenderer';
import { useI18n } from '@/i18n/provider';
import { useTheme } from '@/lib/client/theme-context';
import { errorMessage } from '@/lib/api/observation';
import type { SkillFile } from '@/lib/api/optimization';

type SkillFrontmatter = { name?: string; description?: string; body: string };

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

function FileIcon({ name }: { name: string }) {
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
        if (p.includes('scripts/')) cats.scripts.push(p);
        else if (p.includes('references/')) cats.references.push(p);
        else cats.main.push(p);
    }
    return cats;
}

function detectLanguage(path: string): string {
    if (path.endsWith('.py')) return 'python';
    if (path.endsWith('.sh')) return 'shell';
    if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript';
    if (path.endsWith('.js')) return 'javascript';
    if (path.endsWith('.json')) return 'json';
    if (path.endsWith('.md')) return 'markdown';
    if (path.endsWith('.yaml') || path.endsWith('.yml')) return 'yaml';
    return 'plaintext';
}

interface Props {
    files: Record<string, string>;
    paths: string[];
    loadContent: (path: string, signal: AbortSignal) => Promise<SkillFile>;
}

type Preview = { path: string; file: SkillFile } | { path: string; error: unknown };

export function SkillOptimizationFilePreview({ files, paths: supplied, loadContent }: Props) {
    const { t } = useI18n();
    const { theme } = useTheme();
    const paths = useMemo(() => [...new Set(supplied)].sort(), [supplied]);
    const [selected, select] = useState('SKILL.md');
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [loaded, setLoaded] = useState<Preview>();
    const active = paths.includes(selected) ? selected : paths[0] ?? '';
    const direct = Object.hasOwn(files, active) ? files[active] : undefined;
    const result = loaded?.path === active ? loaded : undefined;

    useEffect(() => {
        if (direct !== undefined || !active) return;
        const request = new AbortController();
        void loadContent(active, request.signal).then(
            file => { if (!request.signal.aborted) setLoaded({ path: active, file }); },
            error => { if (!request.signal.aborted) setLoaded({ path: active, error }); },
        );
        return () => request.abort();
    }, [active, direct, loadContent]);

    const file = result && 'file' in result ? result.file : undefined;
    const content = direct ?? (file?.isText ? file.content : undefined);
    const isMarkdown = active.toLowerCase().endsWith('.md');
    const frontmatter = useMemo(() => isMarkdown && content ? parseSkillFrontmatter(content) : null, [isMarkdown, content]);
    const cats = useMemo(() => categorize(paths), [paths]);
    const categoryLabels = { main: t('optimization.parity.mainDocument'), scripts: 'SCRIPTS', references: 'REFERENCES' };
    const language = detectLanguage(active);

    function toggleCategory(cat: string) {
        setCollapsed(previous => {
            const next = new Set(previous);
            if (next.has(cat)) next.delete(cat);
            else next.add(cat);
            return next;
        });
    }

    if (!paths.length) return <div className="skopt-fp-empty">{t('optimization.parity.noFiles')}</div>;

    return <div className="skopt-fp-root">
        <aside className="skopt-fp-tree">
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
                        {list.map(path => <button type="button" aria-pressed={active === path} key={path}
                            className={`skopt-fp-file ${active === path ? 'active' : ''}`} onClick={() => select(path)} title={path}>
                            <FileIcon name={path} />
                            <span className="name">{path.split('/').pop()}</span>
                        </button>)}
                    </div>}
                </div>;
            })}
        </aside>
        <div className="skopt-fp-body">
            <div className="skopt-fp-bread"><FileIcon name={active} /><span>{active}</span></div>
            <div className="skopt-fp-content">
                {result && 'error' in result ? <p role="alert" className="skopt-fp-empty">{errorMessage(result.error)}</p> :
                    file && !file.isText ? <p className="skopt-fp-empty">{t('optimization.skillOptimization.binaryFile')}{file.size}{' ' + t('optimization.skillOptimization.bytesPreviewUnavailable')}</p> :
                    content === undefined ? <p role="status" className="skopt-fp-empty">{t('optimization.skillGeneratorFiles.loadingFile')}</p> :
                    !content ? <p className="skopt-fp-empty">{t('optimization.skillOptimization.thisFileIsEmpty')}</p> :
                    isMarkdown ? <div className="skopt-fp-md">
                        {frontmatter && (frontmatter.name || frontmatter.description) && <div className="skopt-fp-frontmatter-card">
                            <div className="skopt-fp-frontmatter-label">{t('optimization.parity.skillMetadata')}</div>
                            {frontmatter.name && <div className="skopt-fp-frontmatter-name">{frontmatter.name}</div>}
                            {frontmatter.description && <div className="skopt-fp-frontmatter-desc">{frontmatter.description}</div>}
                        </div>}
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{frontmatter?.body ?? content}</ReactMarkdown>
                    </div> : language === 'plaintext' ? <pre>{content}</pre> : <CodeRenderer code={content} lang={language} theme={theme} />}
                {file?.isText && file.truncated && <p role="status" className="px-4 py-2 text-sm text-foreground-muted">{t('optimization.skillOptimization.thisFileIsTooLargeToDisplayIn')}</p>}
            </div>
        </div>
    </div>;
}

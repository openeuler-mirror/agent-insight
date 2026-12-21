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
import { CodeRenderer } from '@/components/modules/observation/SmartViewer/renderers/CodeRenderer';
import { useI18n } from '@/i18n/provider';
import { useTheme } from '@/lib/shared/client/theme-context';
import { errorMessage } from '@/lib/shared/errors/api-request';
import type { SkillFile } from '@/lib/api/modules/optimization/optimization';
import { SkillFileIcon, SkillWorkspaceExplorer, SkillWorkspaceMarkdown } from './SkillWorkspaceFileParts';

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
    const language = detectLanguage(active);

    if (!paths.length) return <div className="skopt-fp-empty">{t('optimization.parity.noFiles')}</div>;

    return <div className="skopt-fp-root">
        <aside className="skopt-fp-tree">
            <SkillWorkspaceExplorer paths={paths} active={active} select={select} />
        </aside>
        <div className="skopt-fp-body">
            <div className="skopt-fp-bread"><SkillFileIcon name={active} /><span>{active}</span></div>
            <div className="skopt-fp-content">
                {result && 'error' in result ? <p role="alert" className="skopt-fp-empty">{errorMessage(result.error)}</p> :
                    file && !file.isText ? <p className="skopt-fp-empty">{t('optimization.skillOptimization.binaryFile')}{file.size}{' ' + t('optimization.skillOptimization.bytesPreviewUnavailable')}</p> :
                    content === undefined ? <p role="status" className="skopt-fp-empty">{t('optimization.skillGeneratorFiles.loadingFile')}</p> :
                    !content ? <p className="skopt-fp-empty">{t('optimization.skillOptimization.thisFileIsEmpty')}</p> :
                    isMarkdown ? <SkillWorkspaceMarkdown content={content} /> : language === 'plaintext' ? <pre>{content}</pre> : <CodeRenderer code={content} lang={language} theme={theme} />}
                {file?.isText && file.truncated && <p role="status" className="px-4 py-2 text-sm text-foreground-muted">{t('optimization.skillOptimization.thisFileIsTooLargeToDisplayIn')}</p>}
            </div>
        </div>
    </div>;
}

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

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { loader, type Monaco } from '@monaco-editor/react';
import { useI18n } from '@/i18n/provider';

function detectDiffLanguage(path: string): string {
  if (path.endsWith('.py')) return 'python';
  if (path.endsWith('.sh')) return 'shell';
  if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript';
  if (path.endsWith('.js') || path.endsWith('.jsx')) return 'javascript';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.md')) return 'markdown';
  if (path.endsWith('.yaml') || path.endsWith('.yml')) return 'yaml';
  return 'plaintext';
}

export function MonacoDiffEditor({
  path,
  before,
  after,
  mode,
  fallback,
}: {
  path: string;
  before: string;
  after: string;
  mode: 'inline' | 'split';
  fallback: ReactNode;
}) {
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ReturnType<Monaco['editor']['createDiffEditor']> | null>(null);
  const [ready, setReady] = useState(false);
  const options = useMemo(() => ({
    fontSize: 12,
    readOnly: true,
    renderSideBySide: mode === 'split',
    originalAriaLabel: t('optimization.skillCandidateRecords.before'),
    modifiedAriaLabel: t('optimization.skillCandidateRecords.after'),
    useInlineViewWhenSpaceIsLimited: false,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout: true,
    wordWrap: 'on' as const,
    renderOverviewRuler: false,
    scrollbar: { useShadows: false },
  }), [mode, t]);

  useEffect(() => {
    const node = container.current;
    if (!node) return;
    setReady(false);
    const loading = loader.init();
    let active = true;
    let dispose: (() => void) | undefined;
    void loading.then(monaco => {
      if (!active) return;
      const language = detectDiffLanguage(path);
      const original = monaco.editor.createModel(before, language);
      const modified = monaco.editor.createModel(after, language);
      const editor = monaco.editor.createDiffEditor(node, { theme: 'light' });
      editorRef.current = editor;
      editor.setModel({ original, modified });
      dispose = () => {
        editorRef.current = null;
        editor.dispose();
        original.dispose();
        modified.dispose();
      };
      setReady(true);
    }, () => { /* The line preview remains available if Monaco fails to load. */ });
    return () => {
      active = false;
      if (dispose) dispose();
      else loading.cancel();
    };
  }, [path, before, after]);

  useEffect(() => {
    if (ready) editorRef.current?.updateOptions(options);
  }, [ready, options]);

  return <>
    <div ref={container} className="h-[324px] w-full" hidden={!ready} />
    {!ready && fallback}
  </>;
}

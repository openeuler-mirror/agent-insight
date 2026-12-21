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

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { loader, type Monaco } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';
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
  const editorRef = useRef<MonacoEditor.IStandaloneDiffEditor | null>(null);
  const previousMode = useRef(mode);
  const [monaco, setMonaco] = useState<Monaco>();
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
  const initialOptions = useEffectEvent(() => options);

  useEffect(() => {
    const loading = loader.init();
    void loading.then(setMonaco, () => { /* Keep the line preview if Monaco fails to load. */ });
    return () => loading.cancel();
  }, []);

  useLayoutEffect(() => {
    const node = container.current;
    if (!monaco || !node) return;
    // Monaco measures its host and starts observing resizes at construction.
    // Mount it only after the visible, sized container replaces the fallback.
    const editor = monaco.editor.createDiffEditor(node, { theme: 'light', ...initialOptions() });
    const language = detectDiffLanguage(path);
    const original = monaco.editor.createModel(before, language);
    const modified = monaco.editor.createModel(after, language);
    editorRef.current = editor;
    editor.setModel({ original, modified });
    editor.revealFirstDiff();
    return () => {
      editorRef.current = null;
      editor.setModel(null);
      editor.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [monaco, path, before, after]);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    const switching = previousMode.current !== mode;
    previousMode.current = mode;
    if (!editor) return;

    // Wrapping changes the scroll offset of a diff when the pane width changes.
    const modified = editor.getModifiedEditor();
    const visible = switching ? modified.getVisibleRanges() : [];
    const anchor = switching && editor.getLineChanges()?.find(change =>
      visible.some(range => range.startLineNumber <= change.modifiedStartLineNumber
        && change.modifiedStartLineNumber <= range.endLineNumber));
    editor.updateOptions(options);
    if (!anchor) return;

    const frame = requestAnimationFrame(() => {
      if (editorRef.current === editor) modified.revealLineInCenter(anchor.modifiedStartLineNumber);
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, options]);

  return monaco ? <div ref={container} className="h-[324px] w-full" /> : fallback;
}

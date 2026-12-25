'use client';

import { Editor, type OnMount } from '@monaco-editor/react';
import { MessageSquare } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { skillFileReference, type SkillFileReference } from '@/lib/modules/optimization/skill-file-references';

type MonacoEditor = Parameters<OnMount>[0];

export function SkillWorkspaceCodeEditor({ path, sessionId, value, readOnly, canQuote, onChange, onSelection, onQuote }: {
  path: string;
  sessionId: string;
  value: string;
  readOnly: boolean;
  canQuote: boolean;
  onChange: (value: string) => void;
  onSelection: (reference: SkillFileReference | undefined) => void;
  onQuote: (reference: SkillFileReference) => void;
}) {
  const { t } = useI18n();
  const region = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<MonacoEditor>();
  const [bubble, setBubble] = useState<{ reference: SkillFileReference; x: number; y: number }>();
  const quote = useRef(onQuote);
  const label = t('optimization.skillGeneratorFiles.addToChat');

  useLayoutEffect(() => { quote.current = onQuote; }, [onQuote]);

  useEffect(() => {
    if (!editor) return;
    function reference() {
      const selection = editor?.getSelection();
      const model = editor?.getModel();
      if (!selection || selection.isEmpty() || !model) return;
      return skillFileReference(path, model.getValue(), model.getOffsetAt(selection.getStartPosition()), model.getOffsetAt(selection.getEndPosition()));
    }

    const subscriptions = [
      editor.addAction({
        id: 'agent-insight.add-source-to-chat',
        label,
        precondition: 'editorHasSelection',
        contextMenuOrder: 0,
        contextMenuGroupId: 'navigation',
        run: () => {
          const selected = reference();
          if (canQuote && selected) quote.current(selected);
        },
      }),
      editor.onDidChangeCursorSelection(() => { onSelection(reference()); setBubble(undefined); }),
      editor.onMouseDown(() => setBubble(undefined)),
      editor.onDidScrollChange(() => setBubble(undefined)),
      editor.onMouseUp(() => {
        const selected = reference();
        const selection = editor.getSelection();
        const node = editor.getDomNode();
        const container = region.current;
        if (!canQuote || !selected || !selection || !node || !container) return;
        const position = editor.getScrolledVisiblePosition(selection.getEndPosition());
        if (!position) return;
        const editorRect = node.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        setBubble({
          reference: selected,
          x: Math.max(8, Math.min(editorRect.left - containerRect.left + position.left + 4, container.clientWidth - 120)),
          y: Math.max(0, Math.min(editorRect.top - containerRect.top + position.top + position.height + 4, container.clientHeight - 32)),
        });
      }),
    ];
    return () => subscriptions.forEach(subscription => subscription.dispose());
  }, [editor, path, label, onSelection, canQuote]);

  const language = path.endsWith('.sh') ? 'shell' : path.endsWith('.json') ? 'json' : path.endsWith('.py') ? 'python' : 'markdown';
  const ariaLabel = t('optimization.skillGeneratorFiles.fileContent');
  const modelPath = 'skill-generator://' + encodeURIComponent(sessionId) + path.split('/').map(encodeURIComponent).join('/');

  return <div ref={region} className="generator-source-editor relative min-h-64 flex-1">
    <div className="absolute inset-0">
      <Editor
        height="100%"
        path={modelPath}
        language={language}
        value={value}
        theme="light"
        options={{
          ariaLabel,
          fontSize: 13,
          minimap: { enabled: false },
          automaticLayout: true,
          readOnly,
          contextmenu: true,
          wordWrap: 'on',
        }}
        loading={<textarea aria-label={ariaLabel} className="h-full w-full resize-none rounded-md border border-input bg-background p-2 font-mono text-sm"
          value={value} disabled={readOnly} onChange={event => onChange(event.target.value)} onSelect={event => {
            const source = event.currentTarget;
            onSelection(skillFileReference(path, source.value, source.selectionStart, source.selectionEnd));
          }} />}
        onChange={next => onChange(next ?? '')}
        onMount={setEditor}
      />
    </div>
    {canQuote && bubble && <Button type="button" size="sm" className="generator-add-quote absolute z-10"
      style={{ left: bubble.x, top: bubble.y }} onPointerDown={event => event.preventDefault()} onClick={() => {
        onQuote(bubble.reference);
        setBubble(undefined);
      }}><MessageSquare className="size-3.5" aria-hidden />{label}</Button>}
  </div>;
}

'use client';

import { FileText } from 'lucide-react';
import { memo, useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { useI18n } from '@/i18n/provider';
import {
  skillGeneratorMessageParts, skillGeneratorReferenceMarker, skillReferenceSnippetLimit, type SkillFileReference,
} from '@/lib/modules/optimization/skill-file-references';

export type SkillGeneratorDraft = { body: string; references: SkillFileReference[] };
export type SkillGeneratorRichInputHandle = {
  insert: (reference: SkillFileReference) => void;
  read: () => SkillGeneratorDraft;
  clear: () => void;
};

const spaceAfterChip = '\u00a0';
const fileIconPath = 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6';

function referenceName(path: string) {
  return path.split('/').at(-1) || path;
}

function placeSelection(range: Range) {
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function restoreSelectionRange(root: HTMLDivElement, saved?: Range) {
  if (saved && root.contains(saved.startContainer) && root.contains(saved.endContainer)) return saved.cloneRange();
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  return range;
}

export function SkillGeneratorRichInput({ ref, disabled, invalid, onChange }: {
  ref: Ref<SkillGeneratorRichInputHandle>;
  disabled: boolean;
  invalid: boolean;
  onChange: (draft: SkillGeneratorDraft) => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLDivElement>(null);
  const lastRange = useRef<Range>(undefined);
  const references = useRef(new Map<string, SkillFileReference>());
  const nextId = useRef(0);

  useEffect(() => {
    function rememberSelection() {
      const current = window.getSelection();
      if (!input.current || !current?.rangeCount) return;
      const range = current.getRangeAt(0);
      if (input.current.contains(range.startContainer) && input.current.contains(range.endContainer)) {
        lastRange.current = range.cloneRange();
      }
    }
    document.addEventListener('selectionchange', rememberSelection);
    return () => document.removeEventListener('selectionchange', rememberSelection);
  }, []);

  function read(): SkillGeneratorDraft {
    const ordered: SkillFileReference[] = [];
    let body = '';
    function walk(node: Node) {
      if (node.nodeType === Node.TEXT_NODE) {
        body += node.textContent ?? '';
        return;
      }
      if (!(node instanceof HTMLElement)) return;
      const reference = references.current.get(node.dataset.chipId ?? '');
      if (reference) {
        ordered.push(reference);
        body += skillGeneratorReferenceMarker(ordered.length, t);
        return;
      }
      if (node.tagName === 'BR') {
        body += '\n';
        return;
      }
      if ((node.tagName === 'DIV' || node.tagName === 'P') && body && !body.endsWith('\n')) body += '\n';
      node.childNodes.forEach(walk);
    }
    input.current?.childNodes.forEach(walk);
    return { body: body.replaceAll(spaceAfterChip, ' ').trim(), references: ordered };
  }

  function report() { onChange(read()); }

  function insert(reference: SkillFileReference) {
    const root = input.current;
    if (!root || disabled) return;
    const range = restoreSelectionRange(root, lastRange.current);
    root.focus();
    range.deleteContents();

    const id = String(++nextId.current);
    const chip = document.createElement('span');
    chip.contentEditable = 'false';
    chip.dataset.chipId = id;
    chip.className = 'generator-inline-reference';
    chip.title = reference.path;

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.classList.add('generator-inline-reference-icon');
    const outline = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    outline.setAttribute('d', fileIconPath);
    icon.append(outline);

    const name = document.createElement('span');
    name.className = 'generator-inline-reference-name';
    name.textContent = referenceName(reference.path);
    const lines = document.createElement('span');
    lines.className = 'generator-inline-reference-lines';
    lines.textContent = reference.start === reference.end ? String(reference.start) : reference.start + '-' + reference.end;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.tabIndex = -1;
    remove.className = 'generator-inline-reference-remove';
    remove.setAttribute('aria-label', t('optimization.parity.removeReference'));
    remove.textContent = '×';
    chip.append(icon, name, lines, remove);

    range.insertNode(chip);
    const space = document.createTextNode(spaceAfterChip);
    chip.after(space);
    range.setStartAfter(space);
    range.collapse(true);
    placeSelection(range);
    lastRange.current = range.cloneRange();
    references.current.set(id, { ...reference, text: reference.text.slice(0, skillReferenceSnippetLimit + 1) });
    report();
  }

  useImperativeHandle(ref, () => ({
    insert,
    read,
    clear() {
      input.current?.replaceChildren();
      references.current.clear();
      lastRange.current = undefined;
      report();
    },
  }));

  return <div ref={input} role="textbox" aria-multiline="true" aria-disabled={disabled} aria-invalid={invalid}
    aria-label={t('optimization.skillGenerator.message')} className="generator-message-input generator-rich-input"
    data-placeholder={t('optimization.skillGenerator.describeRequest')}
    contentEditable={!disabled} suppressContentEditableWarning onInput={report}
    onKeyDown={event => {
      if (disabled || event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.preventDefault();
      event.currentTarget.closest('form')?.requestSubmit();
    }}
    onPaste={event => {
      event.preventDefault();
      if (disabled) return;
      const value = event.clipboardData.getData('text/plain');
      if (!value) return;
      if (!document.execCommand('insertText', false, value)) {
        const range = restoreSelectionRange(event.currentTarget, lastRange.current);
        range.deleteContents();
        const text = document.createTextNode(value);
        range.insertNode(text);
        range.setStartAfter(text);
        range.collapse(true);
        placeSelection(range);
        lastRange.current = range.cloneRange();
        report();
      }
    }}
    onDrop={event => event.preventDefault()}
    onClick={event => {
      if (disabled || !(event.target instanceof Element)) return;
      const chip = event.target.closest('.generator-inline-reference-remove')?.closest<HTMLElement>('[data-chip-id]');
      if (!chip || !event.currentTarget.contains(chip)) return;
      event.preventDefault();
      const range = document.createRange();
      range.setStartBefore(chip);
      range.collapse(true);
      const sibling = chip.nextSibling;
      if (sibling instanceof Text && sibling.data.startsWith(spaceAfterChip)) {
        sibling.deleteData(0, 1);
        if (!sibling.length) sibling.remove();
      }
      chip.remove();
      event.currentTarget.focus();
      placeSelection(range);
      lastRange.current = range.cloneRange();
      report();
    }} />;
}

export const SkillGeneratorUserMessage = memo(function SkillGeneratorUserMessage({ content }: { content: string }) {
  return <>{skillGeneratorMessageParts(content).map((part, index) => typeof part === 'string'
    ? <span key={index}>{part}</span>
    : <span key={index} className="generator-inline-reference" title={part.text}>
      <FileText className="generator-inline-reference-icon" aria-hidden />
      <span className="generator-inline-reference-name">{referenceName(part.path)}</span>
      <span className="generator-inline-reference-lines">{part.lines.replace('–', '-')}</span>
    </span>)}</>;
});

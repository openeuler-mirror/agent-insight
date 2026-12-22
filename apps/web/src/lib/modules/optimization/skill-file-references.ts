import { createTranslator, type Translate } from '../../../i18n/messages';

export interface SkillFileReference {
  path: string;
  start: number;
  end: number;
  text: string;
}

export const skillGeneratorMessageLimit = 32_768;
export const skillReferenceSnippetLimit = 4096;

export function skillFileReference(path: string, value: string, selectionStart: number, selectionEnd: number): SkillFileReference | undefined {
  const text = value.slice(selectionStart, selectionEnd);
  if (!text.trim()) return;
  const start = value.slice(0, selectionStart).split(/\r\n|\r|\n/u).length;
  const end = start + text.replace(/(?:\r\n|\r|\n)$/u, '').split(/\r\n|\r|\n/u).length - 1;
  return { path, start, end, text };
}

export function skillFileReferenceLines(reference: SkillFileReference, t: Translate) {
  return reference.start === reference.end ? t('optimization.parity.lineReference', { line: reference.start })
    : t('optimization.parity.lineRangeReference', { start: reference.start, end: reference.end });
}

export function skillGeneratorReferenceMarker(index: number, t: Translate) {
  return '[' + t('optimization.parity.referenceIndex', { index }) + ']';
}

export function composeSkillGeneratorMessage(message: string, references: readonly SkillFileReference[], t: Translate) {
  if (references.length === 0) return message;
  const footer = references.map((reference, index) => {
    const source = reference.text.slice(0, skillReferenceSnippetLimit);
    const lines = source.split(/\r\n|\r|\n/u, 11);
    const visible = lines.slice(0, 10).join('\n');
    const snippet = visible.split('\n').map(line => '> ' + line).join('\n');
    const truncated = lines.length > 10 || source.length < reference.text.length;
    return skillGeneratorReferenceMarker(index + 1, t) + ' `' + reference.path + '` ' +
      skillFileReferenceLines(reference, t) + '\n' + snippet +
      (truncated ? '\n> ... (' + t('optimization.parity.referenceTruncated') + ')' : '');
  }).join('\n\n');
  return message + '\n\n---\n' + t('optimization.parity.referenceHeading') + '\n\n' + footer;
}

type SkillMessageReference = { path: string; lines: string; text: string };
export type SkillGeneratorMessagePart = string | SkillMessageReference;

const referenceHeadings = (['zh', 'en'] as const).map(locale =>
  createTranslator(locale)('optimization.parity.referenceHeading'));

export function skillGeneratorMessageParts(content: string): SkillGeneratorMessagePart[] {
  const footer = [...content.matchAll(/(?:^|\n\n)---\n([^\n]+)\n\n/gu)].filter(match =>
    referenceHeadings.includes(match[1]) || match[1].startsWith('引用清单（') || match[1].startsWith('References (')).at(-1);
  if (!footer) return [content];
  const entries = content.slice(footer.index + footer[0].length);
  const references = new Map<number, SkillMessageReference>();
  let consumed = 0;
  for (const entry of entries.matchAll(/^\[(?:引用|Ref(?:erence)?)\s*(\d+)\] `([^\n]+)` ([^\n]+)\n((?:> ?[^\n]*(?:\n|$))+)/gmu)) {
    const index = Number(entry[1]);
    if (entries.slice(consumed, entry.index).trim() || index !== references.size + 1) return [content];
    references.set(index, {
      path: entry[2],
      lines: entry[3].replace(/^第\s*|\s*行$|^lines?\s+/giu, ''),
      text: entry[4].replace(/^> ?/gmu, '').trim(),
    });
    consumed = entry.index + entry[0].length;
  }
  if (!references.size || entries.slice(consumed).trim()) return [content];

  const body = content.slice(0, footer.index).trimEnd();
  const parts: SkillGeneratorMessagePart[] = [];
  const shown = new Set<number>();
  let position = 0;
  for (const marker of body.matchAll(/\[(?:引用|Ref(?:erence)?)\s*(\d+)\]/gu)) {
    const index = Number(marker[1]);
    const reference = references.get(index);
    if (!reference) continue;
    if (marker.index > position) parts.push(body.slice(position, marker.index));
    parts.push(reference);
    shown.add(index);
    position = marker.index + marker[0].length;
  }
  if (body.length > position) parts.push(body.slice(position));
  for (const [index, reference] of references) {
    if (!shown.has(index)) {
      if (parts.length) parts.push(' ');
      parts.push(reference);
    }
  }
  return parts;
}

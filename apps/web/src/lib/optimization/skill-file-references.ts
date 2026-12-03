import type { Translate } from '../../i18n/messages';

export interface SkillFileReference {
  path: string;
  start: number;
  end: number;
  text: string;
}

export const skillGeneratorMessageLimit = 32_768;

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

export function composeSkillGeneratorMessage(message: string, references: readonly SkillFileReference[], t: Translate) {
  if (references.length === 0) return message;
  const footer = references.map((reference, index) => {
    const source = reference.text.slice(0, 4096);
    const lines = source.split(/\r\n|\r|\n/u, 11);
    const visible = lines.slice(0, 10).join('\n');
    const snippet = visible.split('\n').map(line => '> ' + line).join('\n');
    const truncated = lines.length > 10 || source.length < reference.text.length;
    return '[' + t('optimization.parity.referenceIndex', { index: index + 1 }) + '] `' + reference.path + '` ' +
      skillFileReferenceLines(reference, t) + '\n' + snippet +
      (truncated ? '\n> ... (' + t('optimization.parity.referenceTruncated') + ')' : '');
  }).join('\n\n');
  return message + '\n\n---\n' + t('optimization.parity.referenceHeading') + '\n\n' + footer;
}

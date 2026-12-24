import type { diffSkillLines } from '../../../lib/modules/optimization/skill-version-line-diff';

type DiffLine = NonNullable<ReturnType<typeof diffSkillLines>>['lines'][number];
export type NumberedDiffLine = DiffLine & { beforeNumber?: number; afterNumber?: number };

export function changeStarts(lines: DiffLine[]) {
  const starts: number[] = [];
  lines.forEach(({ kind }, index) => {
    if (kind !== 'context' && (!index || lines[index - 1].kind === 'context')) starts.push(index);
  });
  return starts;
}

export function compareSkillFiles(before: Record<string, string>, after: Record<string, string>) {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const path of Array.from(paths).sort()) {
    const same = Object.hasOwn(before, path) && Object.hasOwn(after, path) && before[path] === after[path];
    (same ? unchanged : changed).push(path);
  }
  return { changed, unchanged };
}

export function candidateDiffFileStatus(before?: string | null, after?: string | null) {
  if (before == null) return after == null ? 'changed' : 'added';
  return after == null ? 'deleted' : 'modified';
}

export function numberCandidateDiff(lines: DiffLine[]): NumberedDiffLine[] {
  let before = 0;
  let after = 0;
  return lines.map(line => ({
    ...line,
    beforeNumber: line.kind === 'added' ? undefined : ++before,
    afterNumber: line.kind === 'removed' ? undefined : ++after,
  }));
}

export function alignCandidateDiff(lines: NumberedDiffLine[]) {
  const rows: { before?: NumberedDiffLine; after?: NumberedDiffLine }[] = [];
  let removed: NumberedDiffLine[] = [];
  let added: NumberedDiffLine[] = [];

  function flushChanges() {
    const count = Math.max(removed.length, added.length);
    if (!count) return;
    for (let index = 0; index < count; index++) {
      rows.push({ before: removed[index], after: added[index] });
    }
    removed = [];
    added = [];
  }

  for (const line of lines) {
    if (line.kind === 'removed') removed.push(line);
    else if (line.kind === 'added') added.push(line);
    else {
      flushChanges();
      rows.push({ before: line, after: line });
    }
  }
  flushChanges();
  return rows;
}

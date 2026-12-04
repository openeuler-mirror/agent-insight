type LineKind = 'context' | 'added' | 'removed';
type DiffLine = { kind: LineKind; text: string };
type Wave = Map<number, number>;

const maxEditDistance = 512;
const maxLineComparisons = 4_000_000;

function row(kind: LineKind, value: string): DiffLine {
  return { kind, text: value.replace(/\r?\n$/, '') };
}

function previousDiagonal(wave: Wave, diagonal: number, distance: number) {
  const remove = wave.get(diagonal - 1) ?? -1;
  const insert = wave.get(diagonal + 1) ?? -1;
  return diagonal === -distance || (diagonal !== distance && remove < insert) ? diagonal + 1 : diagonal - 1;
}

function readEdits(original: string[], updated: string[], waves: Wave[]) {
  let before = original.length;
  let after = updated.length;
  const reversed: DiffLine[] = [];

  for (let distance = waves.length; distance > 0; distance--) {
    const previous = waves[distance - 1];
    const diagonal = previousDiagonal(previous, before - after, distance);
    const priorBefore = previous.get(diagonal)!;
    const priorAfter = priorBefore - diagonal;
    while (before > priorBefore && after > priorAfter) {
      reversed.push(row('context', original[--before]));
      after--;
    }
    if (before === priorBefore) reversed.push(row('added', updated[--after]));
    else reversed.push(row('removed', original[--before]));
  }
  while (before > 0) reversed.push(row('context', original[--before]));
  return reversed.reverse();
}

function diffChangedRange(original: string[], updated: string[]): DiffLine[] | undefined {
  const originalLines = new Set(original);
  if (!updated.some(line => originalLines.has(line))) {
    return [...original.map(line => row('removed', line)), ...updated.map(line => row('added', line))];
  }

  // Myers' edit graph stores the furthest matched position per diagonal. The work
  // limits keep a highly divergent file from blocking the browser.
  let frontier: Wave = new Map([[1, 0]]);
  const waves: Wave[] = [];
  let comparisons = 0;
  for (let distance = 0; distance <= maxEditDistance; distance++) {
    const next: Wave = new Map();
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const prior = previousDiagonal(frontier, diagonal, distance);
      let before = frontier.get(prior)! + (prior < diagonal ? 1 : 0);
      let after = before - diagonal;
      while (before < original.length && after < updated.length) {
        if (++comparisons > maxLineComparisons) return;
        if (original[before] !== updated[after]) break;
        before++;
        after++;
      }
      if (before >= original.length && after >= updated.length) return readEdits(original, updated, waves);
      next.set(diagonal, before);
    }
    waves.push(next);
    frontier = next;
  }
}

export function diffSkillLines(before: string, after: string): { lines: DiffLine[]; added: number; removed: number } | undefined {
  const original = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const updated = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let start = 0;
  let beforeEnd = original.length;
  let afterEnd = updated.length;
  while (start < beforeEnd && start < afterEnd && original[start] === updated[start]) start++;
  while (beforeEnd > start && afterEnd > start && original[beforeEnd - 1] === updated[afterEnd - 1]) {
    beforeEnd--;
    afterEnd--;
  }
  const edits = diffChangedRange(original.slice(start, beforeEnd), updated.slice(start, afterEnd));
  if (!edits) return;
  const lines = [
    ...original.slice(0, start).map(line => row('context', line)),
    ...edits,
    ...original.slice(beforeEnd).map(line => row('context', line)),
  ];
  return {
    lines,
    added: edits.filter(line => line.kind === 'added').length,
    removed: edits.filter(line => line.kind === 'removed').length,
  };
}

/** Reject whitespace floods and one- or two-symbol padding before matching. */
function degenerate(chars) {
  let spaces = 0;
  const alphabet = new Set();
  for (const c of chars) {
    if (/\s/u.test(c)) spaces++;
    if (!' \t\n'.includes(c)) alphabet.add(c);
  }
  return alphabet.size <= 2 || spaces >= chars.length * .7;
}

/** L1 compares complete, adjacent periods at the tail, without waiting for punctuation. */
function suffixCycle(chars, repeats) {
  const tail = chars.slice(-600);
  const limit = Math.min(150, Math.floor(tail.length / repeats));
  for (let period = 10; period <= limit; period++) {
    const pattern = tail.slice(-period);
    if (degenerate(pattern)) continue;
    if (tail.slice(-period * repeats).join('') === pattern.join('').repeat(repeats)) {
      return { level: 'L1', mode: 'suffix_cycle', count: repeats, period };
    }
  }
}

/** Index the second sequence as in SequenceMatcher, excluding popular anchors on long inputs. */
function indexKey(key) {
  const positions = new Map();
  for (let i = 0; i < key.length; i++) {
    if (!positions.has(key[i])) positions.set(key[i], []);
    positions.get(key[i]).push(i);
  }
  if (key.length >= 200) {
    for (const [c, offsets] of positions) {
      if (offsets.length > Math.floor(key.length / 100) + 1) positions.delete(c);
    }
  }
  return positions;
}

/** Compute the legacy SequenceMatcher ratio from ordered, non-overlapping longest matches. */
function similar(a, b, positions, threshold) {
  if (a === b || threshold === 0) return true;
  const total = a.length + b.length;
  if (2 * Math.min(a.length, b.length) / total < threshold) return false;
  let matched = 0;
  const work = [[0, a.length, 0, b.length]];
  while (work.length) {
    const [lo, hi, left, right] = work.pop();
    let x = lo, y = left, size = 0, previous = new Map();
    for (let i = lo; i < hi; i++) {
      const next = new Map();
      for (const j of positions.get(a[i]) ?? []) {
        if (j < left) continue;
        if (j >= right) break;
        const n = (previous.get(j - 1) ?? 0) + 1;
        next.set(j, n);
        if (n > size) { x = i - n + 1; y = j - n + 1; size = n; }
      }
      previous = next;
    }
    while (x > lo && y > left && a[x - 1] === b[y - 1]) { x--; y--; size++; }
    while (x + size < hi && y + size < right && a[x + size] === b[y + size]) size++;
    if (!size) continue;
    matched += size;
    if (2 * matched / total >= threshold) return true;
    if (lo < x && left < y) work.push([lo, x, left, y]);
    if (x + size < hi && y + size < right) work.push([x + size, hi, y + size, right]);
  }
  return false;
}

/** L2 groups connected clauses. Unrelated pairs must never add up to one loop. */
function similarClauses(text, repeats, threshold) {
  const keys = text.replace(/\x60{3}\w*\n[\s\S]*?\x60{3}/gu, '')
    .split(/[。！？\n]+/u)
    .map(s => (s.replace(/[^a-z0-9一-鿿]+/gu, '').match(/[a-z]+[0-9]*|[0-9]+[a-z]+|[一-鿿]+/gu) ?? []).join(' '))
    .filter(key => key.replaceAll(' ', '').length > 5);
  if (keys.length < repeats) return;
  // Identical keys are a single vertex weighted by their number of occurrences.
  const counts = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const unique = [...counts.keys()];
  const parent = unique.map((_, i) => i);
  const sizes = [...counts.values()];
  function root(i) {
    while (i !== parent[i]) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  }
  for (let j = 1; j < unique.length; j++) {
    const positions = indexKey(unique[j]);
    for (let i = 0; i < j; i++) {
      const a = root(i), b = root(j);
      if (a === b || !similar(unique[i], unique[j], positions, threshold)) continue;
      parent[b] = a;
      sizes[a] += sizes[b];
    }
  }
  const count = Math.max(...sizes);
  if (count >= repeats) return { level: 'L2', mode: 'similar_clauses', count };
}

/** Maintain one bounded code-point window per stream. Scan L1 before L2 and before semantic judging. */
export function createThinkingLoopDetector(config) {
  const settings = config?.detectors?.llm_thinking_loop;
  if (!config || typeof config.enabled !== 'boolean' || typeof settings?.enabled !== 'boolean') {
    throw new Error('OPENCODE_FAULT_RAS_CONFIG_INVALID');
  }
  if (!config.enabled || !settings.enabled) return () => undefined;
  const { detection_start_chars: start, window_max_chars: window,
    loop_repeat_threshold: repeats, similar_clause_sim_threshold: threshold } = settings;
  if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(window) || window < 100 ||
      !Number.isSafeInteger(repeats) || repeats < 2 || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error('OPENCODE_FAULT_RAS_CONFIG_INVALID');
  }
  const maxWindow = Math.min(window, 65_536);
  let tail = [], characters = 0, lastScan = 0;
  return delta => {
    const added = Array.from(delta);
    characters += added.length;
    tail = tail.concat(added).slice(-maxWindow);
    if (characters < start || characters - lastScan < maxWindow) return;
    lastScan = characters;
    if (degenerate(tail)) return;
    const normalized = tail.join('').toLowerCase().replace(/[^\S\n]+/gu, ' ')
      .replace(/(^|\n)\s*(?:\d+[.)]\s*|step\s+[\da-z]+:\s*)/gu, '$1');
    const hit = suffixCycle(Array.from(normalized), repeats) ??
      similarClauses(normalized, repeats, threshold) ??
      (/[.!?]/u.test(normalized) ? similarClauses(normalized.replace(/[.!?]/gu, '。'), repeats, threshold) : undefined);
    if (hit) return { kind: 'llm_thinking_loop', ...hit, threshold: repeats,
      start: characters - tail.length, end: characters };
  };
}

/** Observe one OpenCode session, isolating reasoning and output segments within each model attempt. */
export function createReasoningObserver(config) {
  const detectors = new Map();
  let currentMessage;
  return ({ type, data }) => {
    // A retry can reuse the same assistant message and segment ordinal.
    if (type === 'session.step.started' || type === 'session.step.ended' ||
        type === 'session.step.failed' || type === 'session.tool.called' || type === 'session.tool.input.started' ||
        type === 'session.idle' || type.startsWith('session.execution.')) {
      detectors.clear();
      return;
    }
    if ((type !== 'session.reasoning.delta' && type !== 'session.text.delta') || typeof data.delta !== 'string' ||
        typeof data.assistantMessageID !== 'string' || !data.assistantMessageID ||
        !Number.isSafeInteger(data.ordinal)) return;
    if (currentMessage !== data.assistantMessageID) {
      detectors.clear();
      currentMessage = data.assistantMessageID;
    }
    const part = `${type}:${data.ordinal}`;
    if (!detectors.has(part)) {
      if (detectors.size >= 128) throw new Error('OPENCODE_FAULT_REASONING_PARTS_TOO_LARGE');
      detectors.set(part, createThinkingLoopDetector(config));
    }
    return detectors.get(part)(data.delta);
  };
}

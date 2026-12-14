const clauseEnd = /[.!?。！？\n]+/u;
const lexical = /[^\p{L}\p{N}]/gu;

function informative(clause) {
  return clause.length >= 12 && new Set(clause).size >= 6;
}

function similar(left, right, threshold) {
  if (left === right) return true;
  if (threshold === 0) return true;
  const length = Math.max(left.length, right.length);
  const limit = Math.floor((1 - threshold) * length + Number.EPSILON * length);
  if (Math.abs(left.length - right.length) > limit || !limit) return false;
  // The edit-distance band excludes cells that cannot meet the similarity threshold.
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row++) {
    const next = new Array(right.length + 1).fill(limit + 1);
    next[0] = row;
    for (let col = Math.max(1, row - limit); col <= Math.min(right.length, row + limit); col++) {
      next[col] = Math.min(previous[col] + 1, next[col - 1] + 1,
        previous[col - 1] + Number(left[row - 1] !== right[col - 1]));
    }
    previous = next;
  }
  return previous[right.length] <= limit;
}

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
  let text = '';
  let characters = 0;
  let lastScan = 0;
  return delta => {
    characters += delta.length;
    text = (text + delta).slice(-maxWindow);
    if (characters < start || !clauseEnd.test(delta) || lastScan && characters - lastScan < maxWindow) return;
    const complete = text.split(clauseEnd).slice(characters > maxWindow ? 1 : 0, -1);
    const clauses = complete.map(clause => clause.normalize('NFKC').toLowerCase().replace(lexical, '').slice(0, 512))
      .filter(informative).slice(-128);
    if (clauses.length < repeats) return;
    lastScan = characters;
    const parent = clauses.map((_, index) => index);
    const sizes = clauses.map(() => 1);
    const root = index => {
      while (index !== parent[index]) index = parent[index];
      return index;
    };
    for (let current = 1; current < clauses.length; current++) {
      for (let prior = current - 1; prior >= 0; prior--) {
        const left = root(prior), right = root(current);
        if (left === right || !similar(clauses[current], clauses[prior], threshold)) continue;
        parent[right] = left;
        sizes[left] += sizes[right];
        if (sizes[left] >= repeats) return { kind: 'llm_thinking_loop', count: sizes[left] };
      }
    }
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

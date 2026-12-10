'use strict';
const C = require('./_common');
const {
  fs,
  path,
  truth,
  str,
  repr,
  slice,
  lines,
  rx,
  match,
  sorted,
  equal,
  fail,
  isObject,
} = C;
const KINDS = ['event', 'context', 'trace', 'post_merge'],
  SOURCES = ['hard_error', 'risk_sweep'],
  HIT_KINDS = ['event', 'context', 'trace'];
const SPEC_KEYS = [
  'id',
  'name',
  'kind',
  'source',
  'strength',
  'requires',
  'routable',
  'hidden_in_view',
  'merge_key',
  'marker',
];
const HIT_ONLY_KEYS = [
    'source',
    'strength',
    'requires',
    'hidden_in_view',
    'merge_key',
  ],
  POST_ONLY_KEYS = ['marker'];
const text_of = (e) =>
  ['belief', 'output', 'error'].map((k) => str(e[k] || '')).join('\n');
function tool_evidence(e) {
  const meta = e.meta || {},
    out = str(e.output || '');
  if (e.event_type === 'tool_result' || meta.role === 'tool') {
    let args = str(e.input || '');
    if (args.startsWith('{')) {
      try {
        const parsed = JSON.parse(args);
        args = isObject(parsed) ? parsed.command || parsed.cmd || '' : parsed;
      } catch {}
    }
    return [meta.tool ?? null, str(args), out];
  }
  const at = out.indexOf('\n->'),
    head = at < 0 ? out : out.slice(0, at),
    result = at < 0 ? '' : out.slice(at + 3),
    tool = meta.tool;
  if (tool) {
    const prefix = tool + ':',
      prefixed = head.startsWith(prefix);
    return [
      tool,
      prefixed ? head.slice(prefix.length).trim() : str(e.input || ''),
      at >= 0 ? result.trimStart() : prefixed ? '' : out,
    ];
  }
  if (out.startsWith('$ ')) {
    const at = out.indexOf('\n');
    return [
      'shell',
      at < 0 ? out.slice(2) : out.slice(2, at),
      at < 0 ? '' : out.slice(at + 1),
    ];
  }
  return [null, '', ''];
}
function result_text(e) {
  const result = tool_evidence(e)[2];
  if (result.startsWith('{')) {
    try {
      const fields = JSON.parse(result);
      return ['stdout', 'stderr', 'output']
        .filter((k) => typeof fields[k] === 'string')
        .map((k) => fields[k])
        .join('\n');
    } catch {
      return result;
    }
  }
  return result;
}
const error_evidence = (e) =>
  [result_text(e), str(e.error || '')].filter(Boolean).join('\n');
const HARD_FAILURE = rx(
  '^\\s*(?:STDERR:\\s*)?(?:Traceback \\(most recent call last\\):|FAILED(?:\\s|$)|(?:AssertionError|SyntaxError|IndentationError):|AssertionError\\s*$|(?:/[^\\s:]+/)?(?:ba|da|z|k)?sh:.*\\b[Ss]yntax error:|ERROR:\\s*Invalid `path` parameter:|panic:|Segmentation fault\\b)',
  'm'
);
const EXIT_FAILURE = rx(
  '^\\s*(?:\\[\\s*)?(?:EXIT_CODE\\s*=|(?:exit(?: code)?|return code)\\s*[:=])\\s*[+-]?[1-9]\\d*\\b',
  'im'
);
const is_masked_failure = (e) =>
  ['success', 'unknown'].includes(e.status) &&
  !!(
    match(HARD_FAILURE, result_text(e)) || match(EXIT_FAILURE, result_text(e))
  );
const execution_scope = (e) => [
  ((e.meta || {}).source_refs || [])[0]?.executionId ?? null,
  e.agent_name ?? null,
];
function command_key(e) {
  const [tool, command] = tool_evidence(e);
  if (command.trim()) return [...execution_scope(e), tool, command.trim()];
}
const norm_cmd = (s) =>
  slice((s || '').replace(/[\s\x1c-\x1f]+/gu, ' ').trim(), 0, 160);
function quote_for(e, pattern) {
  const blob = ['output', 'error', 'belief', 'input']
    .map((k) => str(e[k] || ''))
    .join('\n');
  if (pattern) {
    const m = match(pattern, blob);
    if (m) return slice(m[0], 0, 220);
  }
  for (const line of lines(blob)) {
    if (line.trim()) return slice(line.trim(), 0, 220);
  }
  return '';
}
class Registry {
  constructor(signals, errors, broken) {
    this.signals = signals;
    this.errors = errors;
    this.broken = broken;
    this.stuck = [];
    this.order = this._hit_order();
    this.post_order = Object.values(signals)
      .filter((s) => s.kind === 'post_merge')
      .map((s) => s.id)
      .sort();
  }
  _hit_order() {
    const pending = new Map(
      Object.values(this.signals)
        .filter((s) => HIT_KINDS.includes(s.kind))
        .map((s) => [s.id, s.requires])
    );
    const out = [];
    while (pending.size) {
      const ready = [...pending]
        .filter(([, req]) => req.every((x) => out.includes(x)))
        .map(([id]) => id);
      if (!ready.length) {
        this.stuck = [...pending.keys()].sort();
        out.push(...this.stuck);
        break;
      }
      const id = sorted(ready, (id) => [
        this.signals[id].source === 'hard_error' ? 0 : 1,
        id,
      ])[0];
      out.push(id);
      pending.delete(id);
    }
    return out;
  }
  ordered() {
    return [...this.order, ...this.post_order]
      .filter((id) => this.signals[id])
      .map((id) => this.signals[id]);
  }
  vocab() {
    return Object.fromEntries(this.ordered().map((s) => [s.id, s.name]));
  }
  routable_ids() {
    return this.ordered()
      .filter((s) => s.routable)
      .map((s) => s.id);
  }
  non_routable_ids() {
    return this.ordered()
      .filter((s) => !s.routable)
      .map((s) => s.id);
  }
  view_hidden_ids() {
    return new Set(
      Object.values(this.signals)
        .filter((s) => s.hidden_in_view)
        .map((s) => s.id)
    );
  }
  marker_ids() {
    return this.post_order.filter((id) => this.signals[id].marker);
  }
  non_merge_keys() {
    return new Set(
      Object.values(this.signals)
        .filter((s) => HIT_KINDS.includes(s.kind) && !s.merge_key)
        .map((s) => s.id)
    );
  }
}
const default_signal_dir = () => path.join(__dirname, 'signals');
function validate(stem, spec) {
  if (!isObject(spec)) return ['缺 SPEC（或 SPEC 不是字典）'];
  const bad = [];
  if (!/^[a-z][a-z0-9_]*$/.test(stem))
    bad.push(
      `文件名 ${repr(stem)} 不是合法信号 id（小写字母、数字、下划线，以字母开头）`
    );
  for (const k of Object.keys(spec)
    .filter((k) => !SPEC_KEYS.includes(k))
    .sort())
    bad.push(
      `SPEC 有未知键 ${repr(k)}（写了脚本也不读；允许：${SPEC_KEYS.join(' / ')}）`
    );
  const sid = spec.id;
  if (sid !== stem)
    bad.push(
      `id 须等于文件名（SPEC 里是 ${repr(sid)}，文件名是 ${repr(stem)}）`
    );
  if (typeof spec.name !== 'string' || !spec.name.trim())
    bad.push(
      'name 为空或不是字符串——fault_modes.js signals / routing 显示的中文名就取它'
    );
  const kind = spec.kind;
  if (!KINDS.includes(kind))
    return [...bad, `kind 须为 ${KINDS.join(' / ')}（现 ${repr(kind)}）`];
  if (HIT_KINDS.includes(kind)) {
    for (const k of POST_ONLY_KEYS)
      if (Object.hasOwn(spec, k))
        bad.push(`${kind} 类信号不接受 ${repr(k)}（marker 只用于 post_merge）`);
    if (!SOURCES.includes(spec.source))
      bad.push(
        `缺 source 或取值非法（现 ${repr(spec.source)}）——须为 hard_error（硬报错）或 risk_sweep（风险扫描）`
      );
    if (
      typeof spec.strength !== 'number' ||
      !(spec.strength > 0 && spec.strength <= 1)
    )
      bad.push(`缺 strength 或不在 (0, 1] 内（现 ${repr(spec.strength)}）`);
    const req = spec.requires ?? [];
    if (!Array.isArray(req) || !req.every((x) => typeof x === 'string' && x))
      bad.push('requires 须为信号 id 数组');
    else if (req.includes(sid)) bad.push('requires 不能写自己');
  } else
    for (const k of HIT_ONLY_KEYS)
      if (Object.hasOwn(spec, k))
        bad.push(
          `post_merge 类信号不接受 ${repr(k)}（它不产生命中，只在候选合并后追加自己的 id 或打标记）`
        );
  for (const k of ['routable', 'hidden_in_view', 'merge_key', 'marker'])
    if (Object.hasOwn(spec, k) && typeof spec[k] !== 'boolean')
      bad.push(`${k} 须为 true / false（现 ${repr(spec[k])}）`);
  if (spec.marker && (spec.routable ?? true))
    bad.push('marker 信号不参与路由，routable 须写 false');
  return bad;
}
function load_signals(sig_dir = default_signal_dir()) {
  const signals = {},
    errors = [],
    broken = new Set();
  if (!fs.existsSync(sig_dir) || !fs.statSync(sig_dir).isDirectory())
    return new Registry({}, [`信号注册表目录不存在：${sig_dir}`], broken);
  for (const filename of fs
    .readdirSync(sig_dir)
    .filter((n) => n.endsWith('.js') && !n.startsWith('_'))
    .sort()) {
    const stem = filename.slice(0, -3),
      file = path.resolve(sig_dir, filename);
    let mod;
    try {
      delete require.cache[require.resolve(file)];
      mod = require(file);
    } catch (error) {
      errors.push(
        `信号插件 ${filename}：加载失败——${error.name}: ${error.message}`
      );
      broken.add(stem);
      continue;
    }
    if (typeof mod.detect !== 'function') {
      errors.push(
        `信号插件 ${filename}：缺 detect 函数（按 kind 约定入参，命中则 yield）`
      );
      broken.add(stem);
      continue;
    }
    const bad = validate(stem, mod.SPEC);
    if (bad.length) {
      errors.push(...bad.map((m) => `信号插件 ${filename}：${m}`));
      broken.add(stem);
      continue;
    }
    const s = mod.SPEC;
    signals[s.id] = {
      id: s.id,
      name: s.name,
      kind: s.kind,
      source: s.source ?? '',
      strength: s.strength ?? null,
      requires: s.requires || [],
      routable: s.routable ?? true,
      hidden_in_view: s.hidden_in_view ?? false,
      merge_key: s.merge_key ?? true,
      marker: s.marker ?? false,
      doc: (mod.doc || '').trim().split('\n\n')[0].split(/\s+/u).join(' '),
      path: filename,
      detect: mod.detect,
    };
  }
  for (const sid of Object.keys(signals).sort())
    for (const dep of signals[sid].requires)
      if (!signals[dep])
        errors.push(
          `信号插件 ${signals[sid].path}：requires 了未注册的信号 ${repr(dep)}——它可能已被删除；改这里的 requires，或把那个插件文件加回来`
        );
  const reg = new Registry(signals, errors, broken);
  const cyc = reg.stuck.filter((id) =>
    signals[id].requires.every((d) => signals[d])
  );
  if (cyc.length)
    errors.push(
      `信号插件的 requires 成环：${cyc.join('、')} ——依赖只能是单向的`
    );
  return reg;
}
function ready_signals(dir) {
  const reg = load_signals(dir);
  if (reg.errors.length)
    fail(
      '信号注册表有错，规则引擎不能运行：\n  - ' +
        reg.errors.join('\n  - ') +
        '\n修好后再跑；用 node scripts/validate_fault_modes.js 可以单独看这些错误。'
    );
  return reg;
}
class ScanContext {
  constructor(events, goal) {
    this.events = events;
    this.goal = goal;
    this.by_step = new Map(events.map((e) => [e.step_index, e]));
    this.hits = {};
  }
}
class PluginCtx {
  constructor(scan, sig) {
    this._scan = scan;
    this._sig = sig;
    this._wide = ['context', 'trace'].includes(sig.kind);
  }
  _need_wide(what) {
    if (!this._wide)
      throw new Error(
        `${this._sig.id}（kind=event）不能读${what}：event 类信号只能看当前这一条事件；要读前后步骤把 kind 改成 context，要读整条轨迹改成 trace`
      );
  }
  get events() {
    this._need_wide('全部事件');
    return this._scan.events;
  }
  get goal() {
    this._need_wide('任务目标');
    return this._scan.goal;
  }
  event_at(step) {
    this._need_wide('前后步骤');
    return this._scan.by_step.get(step) ?? null;
  }
  text_of(e) {
    return text_of(e);
  }
  norm_cmd(s) {
    return norm_cmd(s);
  }
  quote_for(e, p) {
    return quote_for(e, p);
  }
  hit(e, strength = null, quote = '') {
    const step = isObject(e) ? e.step_index : null;
    if (!this._scan.by_step.has(step))
      throw new Error(
        `${this._sig.id}: ctx.hit(e, …) 的 e 必须是这条轨迹里的事件（step_index=${repr(step)} 不存在）`
      );
    return {
      step_index: step,
      event_id: e.event_id ?? null,
      source: this._sig.source,
      rules: [this._sig.id],
      strength: strength ?? this._sig.strength,
      quote: str(quote),
    };
  }
  _dep(id) {
    this._need_wide('别的信号的命中');
    if (!this._sig.requires.includes(id))
      throw new Error(
        `${this._sig.id}: 读 ${repr(id)} 的命中要先在 SPEC['requires'] 里声明——没声明的信号此时未必已经运行`
      );
  }
  hits_of(id) {
    this._dep(id);
    return [...(this._scan.hits[id] || [])];
  }
  hit_at(id, step) {
    this._dep(id);
    return (this._scan.hits[id] || []).some((h) => h.step_index === step);
  }
}
function as_hit(sig, h) {
  if (
    !isObject(h) ||
    !equal(
      Object.keys(h).sort(),
      ['step_index', 'event_id', 'source', 'rules', 'strength', 'quote'].sort()
    ) ||
    !equal(h.rules, [sig.id]) ||
    h.source !== sig.source
  )
    fail(
      `信号插件 ${sig.path}：detect 只能 yield ctx.hit(...) 造出的命中（不能自己拼 dict）`
    );
  return h;
}
function scan(events, reg, options = {}) {
  reg ??= ready_signals();
  if (reg.errors.length)
    fail(
      '信号注册表有错，规则引擎不能运行：\n  - ' + reg.errors.join('\n  - ')
    );
  const sc = new ScanContext(events, options.goal || ''),
    raw = [];
  for (const sid of reg.order) {
    const sig = reg.signals[sid],
      ctx = new PluginCtx(sc, sig),
      got = [];
    try {
      if (sig.kind === 'trace')
        got.push(...[...sig.detect(ctx)].map((h) => as_hit(sig, h)));
      else
        for (const e of events)
          got.push(...[...sig.detect(e, ctx)].map((h) => as_hit(sig, h)));
    } catch (error) {
      if (error.exitCode) throw error;
      fail(`信号插件 ${sig.path} 运行出错：${error.name}: ${error.message}`);
    }
    sc.hits[sid] = got;
    raw.push(...got);
  }
  return raw;
}
class MergeCtx {
  constructor(events) {
    this.events = events;
    this.by_step = new Map(events.map((e) => [e.step_index, e]));
  }
  event_of(c) {
    return this.by_step.get(c.step_index);
  }
  text_of(e) {
    return text_of(e);
  }
  norm_cmd(s) {
    return norm_cmd(s);
  }
  quote_for(e, p) {
    return quote_for(e, p);
  }
}
function init_markers(cand, reg) {
  for (const id of reg.marker_ids()) cand[id] = false;
}
function apply_post_merge(cand, ctx, reg) {
  for (const id of reg.post_order) {
    const sig = reg.signals[id];
    let got;
    try {
      got = [...sig.detect(cand, ctx)];
    } catch (error) {
      if (error.exitCode) throw error;
      fail(`信号插件 ${sig.path} 运行出错：${error.name}: ${error.message}`);
    }
    if (sig.marker) cand[id] = !!got.length;
    else if (got.length) {
      const extra = [...new Set(got.map(str))].filter((x) => x !== id).sort();
      if (extra.length)
        fail(
          `信号插件 ${sig.path}：post_merge 插件只能追加自己的 id（多出了 ${repr(extra)}）——一个信号一个插件`
        );
      cand.rules = [...new Set([...cand.rules, id])].sort();
    }
  }
}
module.exports = {
  KINDS,
  SOURCES,
  HIT_KINDS,
  SPEC_KEYS,
  text_of,
  tool_evidence,
  result_text,
  error_evidence,
  is_masked_failure,
  execution_scope,
  command_key,
  norm_cmd,
  quote_for,
  Registry,
  default_signal_dir,
  _validate: validate,
  load_signals,
  ready_signals,
  ScanContext,
  PluginCtx,
  scan,
  MergeCtx,
  init_markers,
  apply_post_merge,
};

#!/usr/bin/env node
'use strict';
const C = require('./_common'),
  TOML = require('./_toml');
const { fs, path, isObject: obj, truth: yes, str, repr, sorted, slice } = C;
const CATEGORY_CN = { external: '外部类', internal: '内部类' };
const SILENT_FAULT_CN = {
  always: '总是静默',
  never: '必带报错',
  either: '静默或报错',
};
const SILENT_FAULT_SHORT = { always: '总是', never: '从不', either: '皆有' };
const SILENT_FAULT_RULE = {
  always: '不能用「节点没报错」否定，走两级独立证据',
  never: '节点没有报错即可否定',
  either: '没报错不足以否定；报错是有效线索',
};
const TOP_KEYS = [
  'schema',
  'name',
  'silent_fault',
  'signals',
  'definition',
  'observes',
];
const TABLE_KEYS = ['diagnosis', 'bounds', 'level', 'timeline'];
const DEVELOPMENT_ROLES = {
  manifestation: '故障现象',
  trigger: '触发条件',
  direct_cause: '直接原因',
  root_cause: '根本原因',
};
const REQUIRED_DIAGNOSIS_ROLES = ['manifestation', 'root_cause'];
const DIAGNOSIS_KEYS = [
  'method',
  'manifestation',
  'trigger',
  'direct_cause',
  'root_cause',
];
const CAUSE_KEYS = ['desc', 'example'];
const BOUNDS_KEYS = ['fm', 'distinguish', 'note'];
const LEVEL_KEYS = ['high', 'medium', 'low'];
const TIMELINE_NODE_KEYS = [
  'category',
  'description',
  'id',
  'label',
  'required',
];
const TIMELINE_BUILTINS = {
  root_cause: '根本原因',
  progression: '发展节点',
  manifestation: '故障现象',
};
const SUBCATEGORY_ORDER = {
  mem: { category: 'external', order: 0, chain: 0, cn: '记忆' },
  tool: { category: 'external', order: 1, chain: 0, cn: '工具' },
  input: { category: 'external', order: 2, chain: 0, cn: '输入' },
  ctx: { category: 'external', order: 3, chain: 0, cn: '上下文' },
  sense: { category: 'internal', order: 4, chain: 1, cn: '感知' },
  judge: { category: 'internal', order: 5, chain: 2, cn: '判断' },
  plan: { category: 'internal', order: 6, chain: 3, cn: '规划' },
  exec: { category: 'internal', order: 7, chain: 4, cn: '执行' },
};
const SCHEMA = 'fm/3',
  CUSTOM_PREFIX = 'custom.',
  ID = /^[a-z][a-z_]*\.[a-z][a-z_]*$(?![\s\S])/;
const FAULT_DIMENSIONS = require('../assets/fault-dimensions.json'),
  DIMENSIONS_BY_SUBCATEGORY = Object.fromEntries(
    Object.entries(FAULT_DIMENSIONS).flatMap(([k, d]) =>
      d.subcategories.map((s) => [s, [k, d.label]])
    )
  );
const nonempty = (v) => typeof v === 'string' && !!v.trim();
const unknown = (o, keys) =>
  Object.keys(o)
    .filter((k) => !keys.includes(k))
    .sort();
function is_custom(id) {
  return (
    str(id).startsWith(CUSTOM_PREFIX) && C.len(str(id)) > CUSTOM_PREFIX.length
  );
}
function is_legal_type(id, known = null) {
  id = str(yes(id) ? id : '');
  return !!(known?.has(id) || is_custom(id));
}
function default_fm_dir() {
  return path.resolve(__dirname, '../references/fault-modes');
}
function signal_registry() {
  try {
    return require('./signal_engine').load_signals();
  } catch {
    return null;
  }
}
function signal_vocab() {
  return signal_registry()?.vocab() ?? null;
}
function parse_signals(text) {
  let t = str(yes(text) ? text : '').trim();
  if (t.toLowerCase().startsWith('sig:')) t = t.slice(4);
  return t.split(/[+,，\s\x1c-\x1f]+/u).filter(Boolean);
}
function as_str_list(v) {
  return typeof v === 'string'
    ? v.trim()
      ? [v]
      : []
    : Array.isArray(v)
      ? v.map(str)
      : [];
}
function files(root) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? files(path.join(root, e.name))
        : [path.join(root, e.name)]
    )
    .sort();
}
function load_patterns(fm_dir = null) {
  const root = fm_dir || default_fm_dir(),
    skill_root = path.resolve(__dirname, '..'),
    out = {};
  for (const file of files(root).filter((f) => f.endsWith('.toml'))) {
    if (path.basename(file).startsWith('_') || path.dirname(file) === root)
      continue;
    let data;
    try {
      data = TOML.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e instanceof SyntaxError) continue;
      throw e;
    }
    const fid = path.basename(file, '.toml');
    if (!ID.test(fid)) continue;
    const sub = fid.split('.')[0],
      r = SUBCATEGORY_ORDER[sub] ?? {
        category: path.basename(path.dirname(path.dirname(file))),
        order: 99,
        chain: 99,
        cn: sub,
      },
      diag = obj(data.diagnosis) ? data.diagnosis : {},
      rel = path.relative(skill_root, file),
      dim = DIMENSIONS_BY_SUBCATEGORY[sub] ?? ['other', '其他'];
    out[fid] = {
      id: fid,
      name: str(yes(data.name) ? data.name : ''),
      category: r.category,
      category_cn: CATEGORY_CN[r.category] ?? r.category,
      dimension: dim[0],
      dimension_cn: dim[1],
      subcategory: sub,
      subcategory_cn: r.cn,
      order: r.order,
      chain: r.chain,
      silent_fault: str(yes(data.silent_fault) ? data.silent_fault : ''),
      signals: as_str_list(data.signals),
      definition: str(yes(data.definition) ? data.definition : ''),
      observes: as_str_list(data.observes),
      diagnosis: {
        method: str(yes(diag.method) ? diag.method : ''),
        ...Object.fromEntries(
          Object.keys(DEVELOPMENT_ROLES)
            .filter((k) => obj(diag[k]))
            .map((k) => [k, diag[k]])
        ),
      },
      bounds: (Array.isArray(data.bounds) ? data.bounds : []).filter(obj),
      level: obj(data.level) ? data.level : {},
      timeline: obj(data.timeline) ? data.timeline : {},
      path: rel.startsWith('..' + path.sep) ? file : rel,
      source: file,
    };
  }
  return out;
}
const fm_ids = (dir) => new Set(Object.keys(load_patterns(dir)));
const timeline_nodes = (p) =>
  Object.fromEntries(
    (p.timeline?.nodes ?? [])
      .filter((n) => obj(n) && nonempty(n.id))
      .map((n) => [n.id, n])
  );
const timeline_order = (p) =>
  p.timeline?.order ?? Object.keys(TIMELINE_BUILTINS);
const allows_unlocated_root = (p) => p.category === 'external';
const development_points = (d) =>
  sorted(
    [
      ...Object.keys(DEVELOPMENT_ROLES)
        .filter((k) => yes(d[k]))
        .map((k) => ({ kind: k, ...d[k] })),
      ...(d.additional_points ?? []),
    ],
    (p) => p.step_index
  );
function timeline_definition_errors(t) {
  if (!obj(t) || unknown(t, ['order', 'nodes']).length)
    return ['[timeline] 只允许 order 和 nodes'];
  const nodes = t.nodes ?? [];
  if (!Array.isArray(nodes)) return ['[[timeline.nodes]] 须为表数组'];
  const errors = [],
    ids = new Set();
  for (const n of nodes) {
    if (!obj(n) || unknown(n, TIMELINE_NODE_KEYS).length) {
      errors.push(
        '时间线自定义节点只允许 id、category、label、description、required'
      );
      continue;
    }
    const id = n.id;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_]*$(?![\s\S])/.test(id)) {
      errors.push('时间线自定义节点 id 须为小写标识符');
      continue;
    }
    if (
      Object.hasOwn(DEVELOPMENT_ROLES, id) ||
      Object.hasOwn(TIMELINE_BUILTINS, id) ||
      ids.has(id)
    )
      errors.push(`时间线节点 ${repr(id)} 重复或为内置节点`);
    ids.add(id);
    for (const key of ['category', 'description'])
      if (!nonempty(n[key])) errors.push(`时间线节点 ${repr(id)} 缺 ${key}`);
    if ('label' in n && !nonempty(n.label))
      errors.push(`时间线节点 ${repr(id)} 的 label 须为非空字符串`);
    if ('required' in n && typeof n.required !== 'boolean')
      errors.push(`时间线节点 ${repr(id)} 的 required 须为布尔值`);
  }
  const order = t.order;
  if (order == null && !nodes.length) return errors;
  if (
    !Array.isArray(order) ||
    !order.every((k) => typeof k === 'string') ||
    new Set(order).size !== order.length
  )
    return [
      ...errors,
      '[timeline].order 须为无重复的节点 ID 数组，自定义节点须显式指定顺序',
    ];
  if (
    order.some((k) => !Object.hasOwn(TIMELINE_BUILTINS, k) && !ids.has(k)) ||
    [...ids, 'root_cause', 'manifestation'].some((k) => !order.includes(k))
  )
    return [
      ...errors,
      '[timeline].order 须包含根因、显现及所有自定义节点，只能引用已定义节点',
    ];
  if (
    order.at(-1) !== 'manifestation' ||
    (order.includes('progression') &&
      order.indexOf('progression') < order.indexOf('root_cause'))
  )
    errors.push('发展节点须在根因之后，问题显现须为最后一个节点');
  return errors;
}
const _by_chain = (pats, ids) =>
  sorted(
    [...ids].filter((i) => Object.hasOwn(pats, i)).map((i) => pats[i]),
    (p) => [p.chain, p.order, p.id]
  );
function routing(dir = null) {
  const pats = load_patterns(dir),
    vocab = signal_vocab() ?? {},
    table = new Map();
  for (const p of Object.values(pats))
    for (const s of p.signals) {
      if (!table.has(s)) table.set(s, []);
      table.get(s).push(p.id);
    }
  return [
    ...Object.keys(vocab),
    ...[...table.keys()].filter((s) => !Object.hasOwn(vocab, s)).sort(),
  ].map((s) => [s, _by_chain(pats, table.get(s) ?? []).map((p) => p.id)]);
}
function lookup(dir = null, signal = '') {
  const want = new Set(parse_signals(signal));
  if (!want.size) return [];
  const pats = load_patterns(dir);
  return _by_chain(
    pats,
    Object.keys(pats).filter((id) => pats[id].signals.some((s) => want.has(s)))
  );
}
const block = (title, body) =>
  body.trim().includes('\n')
    ? `${title}：\n${body.trim()}`
    : `${title}：${body.trim()}`;
function render(p) {
  const out = [
      `# ${p.id} · ${p.name}`,
      `归属：${p.category_cn}(${p.category}) / ${p.dimension_cn}维度 / ${p.subcategory_cn}(${p.subcategory}) · 链序 ${p.chain} · 静默故障：${SILENT_FAULT_CN[p.silent_fault] ?? (p.silent_fault || '未填')}（${SILENT_FAULT_RULE[p.silent_fault] ?? ''}）`,
    ],
    vocab = signal_vocab() ?? {};
  out.push(
    '信号：' +
      (p.signals.length
        ? p.signals.map((s) => `${s}（${vocab[s] ?? '?'}）`).join('、')
        : '无（规则引擎没有信号直接指向它，只能靠强制扫描）'),
    '',
    '## 定义',
    p.definition.trim()
  );
  if (yes(p.observes))
    out.push('', '## 现象', ...p.observes.map((o) => '- ' + o));
  const dg = p.diagnosis;
  out.push('', '## 诊断', block('方法论', dg.method ?? ''));
  for (const [key, cn] of Object.entries(DEVELOPMENT_ROLES))
    if (yes(dg[key])) {
      out.push('', block(cn, str(dg[key].desc || '')));
      if (yes(dg[key].example))
        out.push('示例：' + str(dg[key].example).trim());
    }
  if (allows_unlocated_root(p))
    out.push(
      '',
      '外部故障原始现象可核对、根因无法定位时，root_cause 可为 null。'
    );
  if (yes(p.bounds)) {
    out.push('', '## 分界');
    for (const b of p.bounds) {
      out.push(`- ${b.distinguish ?? ''} → ${b.fm ?? ''}`);
      if (str(b.note || '').trim()) out.push('  ' + str(b.note).trim());
    }
  }
  if (yes(p.level)) {
    out.push('', '## 定级');
    for (const [k, cn] of [
      ['high', '高'],
      ['medium', '中'],
      ['low', '低'],
    ])
      out.push(
        cn + '：' + (str(p.level[k] || '').trim() || '用 rules.md 通用判据')
      );
  }
  out.push(
    '',
    '## 发展过程（时间线）',
    '附加节点相对根因和显现的顺序：' + timeline_order(p).join(' → ')
  );
  for (const n of Object.values(timeline_nodes(p)))
    out.push(
      `- ${n.id} · ${n.label || n.category}（${n.category}，${n.required === true ? '必填' : '可选'}）：${n.description}`
    );
  return out.join('\n') + '\n';
}
function lint(fm_dir = null, only = null) {
  const root = fm_dir || default_fm_dir(),
    errs = [],
    warns = [],
    reg = signal_registry();
  let vocab, broken, non_routable, routable;
  if (reg == null) {
    errs.push(
      '信号注册表不可用：import signal_engine 失败（scripts/signal_engine.js）'
    );
    vocab = null;
    broken = new Set();
    non_routable = new Set();
    routable = [];
  } else {
    errs.push(...reg.errors);
    vocab = reg.vocab();
    broken = reg.broken;
    non_routable = new Set(
      Object.values(reg.signals)
        .filter((s) => !s.routable)
        .map((s) => s.id)
    );
    routable = reg.routable_ids();
  }
  const lib_files = () =>
    files(root)
      .filter(
        (f) =>
          fs.statSync(f).isFile() &&
          !path.basename(f).startsWith('.') &&
          path.dirname(f) !== root
      )
      .map((f) => [path.relative(root, f), f]);
  let report = [],
    context = [];
  if (yes(only)) {
    const same = new Set();
    for (const f of only) {
      if (!fs.existsSync(f) || !fs.statSync(f).isFile()) {
        errs.push(`${f}: 文件不存在`);
        continue;
      }
      if (!report.some(([r]) => r === f)) report.push([f, f]);
      same.add(path.resolve(f));
    }
    context = lib_files().filter(([, f]) => !same.has(path.resolve(f)));
  } else {
    if (!fs.existsSync(root))
      return [[`模式库目录不存在：${root}`, ...errs], warns];
    report = lib_files();
  }
  const seen = {},
    docs = {},
    report_fids = new Set();
  function check_file(rel, file, reporting) {
    const ext = path.extname(file),
      fid = path.basename(file, ext),
      err = (msg) => {
        if (reporting) errs.push(fid + ': ' + msg);
      };
    if (ext === '.md') {
      if (reporting)
        errs.push(`${rel}: 模式库现用 .toml，这是旧格式模式文件（残留请删除）`);
      return;
    }
    if (ext !== '.toml' || path.basename(file).startsWith('_')) return;
    if (!ID.test(fid)) {
      if (reporting)
        errs.push(
          `${rel}: id 形状非法（须 xxx.yyy，只能小写字母和下划线，不能有数字、不能三段）: ${repr(fid)}`
        );
      return;
    }
    if (Object.hasOwn(seen, fid) && reporting)
      errs.push(`${fid}: 重复定义（${seen[fid]} 与 ${rel}）`);
    seen[fid] = rel;
    let data;
    try {
      data = TOML.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      if (reporting) errs.push(`${rel}: TOML 解析失败：${e.message}`);
      return;
    }
    docs[fid] = data;
    if (reporting) report_fids.add(fid);
    if (data.schema !== SCHEMA)
      err(`schema 须为 "${SCHEMA}"（现 ${repr(data.schema ?? null)}）`);
    for (const k of TOP_KEYS)
      if (!Object.hasOwn(data, k)) err('缺顶层字段 ' + k);
    for (const k of unknown(data, TABLE_KEYS))
      if (!TOP_KEYS.includes(k))
        err(
          `未知顶层字段 ${repr(k)}（顶层只允许 ${TOP_KEYS.join(' / ')} 与表 ${TABLE_KEYS.join(' / ')}）`
        );
    for (const tname of TABLE_KEYS)
      for (const node of Array.isArray(data[tname])
        ? data[tname]
        : [data[tname]])
        if (obj(node))
          for (const k of TOP_KEYS)
            if (Object.hasOwn(node, k) && !(tname === 'bounds' && k === 'name'))
              err(
                `顶层字段 ${k} 写在了 [${tname}] 之后——TOML 会把它归进这个表；挪到文件开头的普通字段区`
              );
    if (!nonempty(data.name)) err('name 为空——报告里的模式中文名就取它');
    else if (!/[㐀-鿿]/u.test(data.name)) err('name 须包含中文');
    if (!Object.hasOwn(SILENT_FAULT_CN, data.silent_fault))
      err(
        `silent_fault 须为 always / never / either（现 ${repr(data.silent_fault ?? null)}）`
      );
    const sigs = data.signals;
    if (!Array.isArray(sigs)) err('signals 须为数组（没有信号就写 []）');
    else
      for (const s of sigs) {
        if (typeof s !== 'string') err('signals 元素须为字符串: ' + repr(s));
        else if (broken.has(s))
          err(
            `signals 引用了加载失败的信号插件 ${repr(s)}（见上面「信号插件」的错误行）`
          );
        else if (vocab !== null && !Object.hasOwn(vocab, s))
          err(
            `signals 含未注册的值 ${repr(s)}——只能填 scripts/signals/ 里已注册的信号 id（清单：node scripts/fault_modes.js signals），中文描述属于 observes。可用：${routable.join(' / ')}`
          );
        else if (non_routable.has(s))
          err(
            `signals 含不参与路由的信号 ${repr(s)}——它是标记位，只出现在节点视图里，不能用来路由`
          );
      }
    if (!nonempty(data.definition)) err('definition 为空');
    const obs = data.observes;
    if (!Array.isArray(obs) || !obs.length)
      err('observes 须为非空数组（一条一个现象）');
    else if (!obs.every(nonempty)) err('observes 含空字符串');
    if (Array.isArray(obs))
      for (const o of Object.keys(C.counter(obs.map(str)))
        .filter((o) => C.counter(obs.map(str))[o] > 1)
        .sort())
        err('observes 重复：' + repr(slice(o, 0, 30)));
    const dg = data.diagnosis;
    if (!obj(dg)) err('缺 [diagnosis]（方法论 / 故障现象 / 根本原因）');
    else {
      for (const k of unknown(dg, DIAGNOSIS_KEYS))
        err(
          `[diagnosis] 未知键 ${repr(k)}（允许：${DIAGNOSIS_KEYS.join(' / ')}）`
        );
      if (!nonempty(dg.method))
        err('[diagnosis] 缺 method（方法论：查什么、怎么查）');
      for (const ck of Object.keys(DEVELOPMENT_ROLES)) {
        if (!Object.hasOwn(dg, ck) && !REQUIRED_DIAGNOSIS_ROLES.includes(ck))
          continue;
        const c = dg[ck];
        if (!obj(c)) {
          err(`[diagnosis.${ck}] 须为表`);
          continue;
        }
        for (const k of unknown(c, CAUSE_KEYS))
          err(`[diagnosis.${ck}] 未知键 ${repr(k)}（允许：desc / example）`);
        if (!nonempty(c.desc)) err(`[diagnosis.${ck}] 缺 desc`);
        if (!nonempty(c.example)) {
          if (reporting)
            warns.push(`[diagnosis.${ck}] example 为空——show 会显示「待补」`);
        } else if (typeof c.example !== 'string')
          err(`[diagnosis.${ck}] example 须为字符串`);
      }
    }
    let bnd = data.bounds ?? [];
    if (!Array.isArray(bnd)) {
      err('[[bounds]] 须是表数组');
      bnd = [];
    }
    const per_fm = {};
    for (const b of bnd) {
      if (!obj(b)) {
        err('[[bounds]] 元素须为表');
        continue;
      }
      for (const k of unknown(b, BOUNDS_KEYS))
        err(`[[bounds]] 未知键 ${repr(k)}（允许：fm / distinguish / note）`);
      const fm = str(yes(b.fm) ? b.fm : '');
      if (!nonempty(b.distinguish))
        err(`[[bounds]] fm=${repr(fm)} 缺 distinguish（一句话差异）`);
      if ('note' in b && typeof b.note !== 'string')
        err(`[[bounds]] fm=${repr(fm)} 的 note 须为字符串`);
      if (fm) per_fm[fm] = (per_fm[fm] ?? 0) + 1;
    }
    for (const [fm, n] of Object.entries(per_fm))
      if (n > 1)
        err(
          `[[bounds]] 把 ${fm} 列了 ${n} 次——同一路径合并成一条，distinguish 用「；」分隔`
        );
    const lv = data.level ?? {};
    if (!obj(lv)) err('[level] 须为表');
    else {
      for (const k of unknown(lv, LEVEL_KEYS))
        err(`[level] 未知键 ${repr(k)}（允许：high / medium / low）`);
      if (yes(lv) && !Object.values(lv).every(nonempty))
        err('[level] 含空判据');
      if (yes(lv) && !Object.keys(lv).some((k) => LEVEL_KEYS.includes(k)))
        err('[level] 至少要有 high / medium / low 之一');
    }
    for (const message of timeline_definition_errors(data.timeline ?? {}))
      err(message);
    const sub = fid.split('.')[0],
      subreg = SUBCATEGORY_ORDER[sub];
    if (!subreg)
      err(
        `子类 ${repr(sub)} 未登记——新子类要在 scripts/fault_mode_registry.js 的 SUBCATEGORY_ORDER 加一行`
      );
    else if (
      path.basename(path.dirname(file)) !== sub ||
      path.basename(path.dirname(path.dirname(file))) !== subreg.category
    ) {
      const relpath = path.relative(path.resolve(root), path.resolve(file));
      if (
        reporting &&
        yes(only) &&
        (relpath.startsWith('..' + path.sep) || path.isAbsolute(relpath))
      )
        warns.push(
          `${fid}: 文件不在模式库目录——装进库时放到 ${subreg.category}/${sub}/（现 ${rel}）`
        );
      else
        err(
          `目录与子类不符——${repr(sub)} 的模式应放在 ${subreg.category}/${sub}/（现 ${rel}）`
        );
    }
  }
  for (const [rel, f] of context) check_file(rel, f, false);
  for (const [rel, f] of report) check_file(rel, f, true);
  for (const [fid, d] of Object.entries(docs)) {
    if (yes(only) && !report_fids.has(fid)) continue;
    for (const b of Array.isArray(d.bounds) ? d.bounds : []) {
      if (!obj(b)) continue;
      const fm = str(yes(b.fm) ? b.fm : '');
      if (fm === fid)
        errs.push(
          `${fid}: [[bounds]] 指向自己——与本模式自身的区分写进 definition 或 method`
        );
      else if (!Object.hasOwn(docs, fm))
        errs.push(`${fid}: [[bounds]] 指向不存在的模式 ${repr(fm)}`);
    }
  }
  const pairs = new Set(
    Object.entries(docs).flatMap(([fid, d]) =>
      (Array.isArray(d.bounds) ? d.bounds : [])
        .filter(obj)
        .map((b) => JSON.stringify([fid, str(b.fm)]))
    )
  );
  const one_sided = sorted(
    [...pairs]
      .map(JSON.parse)
      .filter(
        ([a, b]) => !pairs.has(JSON.stringify([b, a])) && Object.hasOwn(docs, b)
      )
  );
  for (const [a, b] of one_sided)
    if (!yes(only) || report_fids.has(a))
      warns.push(
        `${a} 把 ${b} 列为分界，${b} 没有回指 ${a}（单边引用，共 ${one_sided.length} 对）`
      );
  if (reg) {
    const got = new Set(
      Object.values(docs).flatMap((d) =>
        Array.isArray(d.signals) ? d.signals : []
      )
    );
    for (const s of routable)
      if (!got.has(s))
        errs.push(
          `孤儿信号 ${repr(s)}：规则引擎会产出它，但没有任何模式的 signals 接住——至少给一个模式加上（node scripts/fault_modes.js signals 可查谁接了谁）`
        );
  }
  return [errs, warns];
}
const check = (dir) => lint(dir)[0];
module.exports = {
  SUBCATEGORY_ORDER,
  CATEGORY_CN,
  FAULT_DIMENSIONS,
  DIMENSIONS_BY_SUBCATEGORY,
  SCHEMA,
  SILENT_FAULT_CN,
  SILENT_FAULT_SHORT,
  SILENT_FAULT_RULE,
  TOP_KEYS,
  TABLE_KEYS,
  DEVELOPMENT_ROLES,
  REQUIRED_DIAGNOSIS_ROLES,
  DIAGNOSIS_KEYS,
  CAUSE_KEYS,
  BOUNDS_KEYS,
  LEVEL_KEYS,
  TIMELINE_NODE_KEYS,
  TIMELINE_BUILTINS,
  CUSTOM_PREFIX,
  is_custom,
  is_legal_type,
  default_fm_dir,
  signal_registry,
  signal_vocab,
  parse_signals,
  load_patterns,
  fm_ids,
  timeline_nodes,
  timeline_order,
  allows_unlocated_root,
  development_points,
  timeline_definition_errors,
  _by_chain,
  routing,
  lookup,
  render,
  lint,
  check,
};

'use strict';
const C = require('./_common'),
  E = require('./signal_engine');
const { rx, match, fullmatch, isObject, str } = C;
const CD_PREFIX = rx('^cd +(/[-\\w./+@]+) +&& +'),
  CWD = rx('^\\[exit_code=-?\\d+, working_dir=(/[^\\]\\n]+)\\]$', 'm'),
  LITERAL_PATH = rx('[\\w./+@-]+');
const MISSING_RESULT = rx(
  '^\\s*(?:\\((?:no observation found|command executed successfully with no output)|\\[(?:exit_code=|the command completed)|<returncode>)',
  'i'
);
const EDITOR_ACTION = rx('EDITOR_(?:CREATE|STR_REPLACE)\\((.*)\\)', 's');
const DELIVERABLE = rx(
  '\\b(?:save|write|export|store|output)\\b[^\\n.!?]{0,90}?\\b(?:to|as|at|in)\\s+[`\'\"]?(/[\\w./+@-]+)|\\b(?:generat(?:e|es)|produc(?:e|es))\\s+(?:(?:a|an|the)\\s+)?[`\'\"]?(/[\\w./+@-]+)',
  'i'
);
const SHELL = new Set([
    'bash',
    'sh',
    'shell',
    'terminal',
    'exec',
    'exec_command',
  ]),
  EDIT = new Set(['edit', 'write', 'write_file', 'replace', 'apply_edit']);
const RESULT_FIELDS = new Set(['stdout', 'stderr', 'output']),
  RESULT_METADATA = new Set([
    'exit_code',
    'exitCode',
    'returncode',
    'returnCode',
    'working_dir',
    'status',
  ]);
function empty_result_wrapper(result) {
  if (!result.startsWith('{')) return false;
  let fields;
  try {
    fields = JSON.parse(result);
  } catch {
    return false;
  }
  if (
    !isObject(fields) ||
    !Object.keys(fields).some((k) => RESULT_FIELDS.has(k))
  )
    return false;
  if (
    Object.keys(fields).some(
      (k) => !RESULT_FIELDS.has(k) && !RESULT_METADATA.has(k)
    )
  )
    return false;
  if (
    !Object.keys(fields).some((k) => RESULT_METADATA.has(k)) &&
    !(Object.hasOwn(fields, 'stdout') && Object.hasOwn(fields, 'stderr'))
  )
    return false;
  for (const key of RESULT_FIELDS) {
    const v =
      typeof fields[key] === 'string' ? fields[key].trim() : fields[key];
    if (v !== null && v !== undefined && v !== '') return false;
  }
  return true;
}
function normalize(value) {
  const special = value.startsWith('//') && !value.startsWith('///');
  const normalized = C.path.posix.normalize(value);
  return (special ? '/' + normalized : normalized).replace(/(.+)\/$/, '$1');
}
function goal_artifacts(goal) {
  const result = new Set(),
    pattern = new RegExp(DELIVERABLE.source, DELIVERABLE.flags + 'g');
  for (const m of goal.matchAll(pattern))
    result.add(normalize((m[1] || m[2]).replace(/\.+$/, '')));
  return result;
}
function path_of(value, cwd) {
  if (typeof value !== 'string' || !fullmatch(LITERAL_PATH, value)) return null;
  if (value.startsWith('/')) return normalize(value);
  if (cwd) return normalize(cwd + '/' + value);
  return null;
}
/** POSIX shlex tokenization with punctuation tokens; this identifies paths, never runs a shell. */
function arguments_(command) {
  if (!command || command.includes('\n')) return [];
  const tokens = [];
  let current = '',
    started = false,
    quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) {
        quote = null;
        started = true;
      } else if (c === '\\' && quote === '"') {
        const next = command[++i];
        if (next === undefined) return [];
        current += (['"', '\\'].includes(next) ? '' : '\\') + next;
      } else current += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (c === '\\') {
      if (i + 1 >= command.length) return [];
      current += command[++i];
      started = true;
    } else if (/[ \t\r\n]/.test(c)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
    } else if (';&|<>'.includes(c)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
      let punctuation = c;
      while (i + 1 < command.length && ';&|<>'.includes(command[i + 1]))
        punctuation += command[++i];
      tokens.push(punctuation);
    } else {
      current += c;
      started = true;
    }
  }
  if (quote) return [];
  if (started) tokens.push(current);
  return tokens.some((t) => t && [...t].every((c) => ';&|<>'.includes(c)))
    ? []
    : tokens;
}
function* file_actions(event) {
  const status = event.status;
  if (status === 'failure' || event.error || E.is_masked_failure(event)) return;
  const [tool, rawCommand, rawResult] = E.tool_evidence(event);
  let command = rawCommand;
  const name = (tool || '').toLowerCase();
  if (status === 'success' && EDIT.has(name)) {
    const p = path_of(command);
    if (p) yield ['edit', p];
    return;
  }
  if (!SHELL.has(name)) return;
  const result = E.result_text(event),
    edit = fullmatch(EDITOR_ACTION, command);
  if (edit) {
    let args;
    try {
      args = JSON.parse(edit[1]);
    } catch {
      return;
    }
    const p = isObject(args) ? path_of(args.path) : null;
    if (
      p &&
      (status === 'success' ||
        match(
          rx(
            '^(?:File created successfully at:|The file .+ has been edited)',
            'm'
          ),
          result
        ))
    )
      yield ['edit', p];
    return;
  }
  const cwdMatch = match(CWD, result);
  let cwd = cwdMatch ? cwdMatch[1] : null;
  const prefix = match(CD_PREFIX, command);
  if (prefix) {
    cwd = prefix[1];
    command = command.slice(prefix[0].length);
  }
  const argv = arguments_(command);
  if (!argv.length) return;
  if (argv[0] === 'cat' && argv.length === 2) {
    const p = path_of(argv[1], cwd),
      observed =
        rawResult.trim() &&
        !match(MISSING_RESULT, rawResult) &&
        !empty_result_wrapper(rawResult) &&
        !rawResult.includes('No such file') &&
        !rawResult.includes('Permission denied');
    if (p && observed) yield ['inspect', p];
    return;
  }
  if (status !== 'success') return;
  if (
    argv[0] === 'test' &&
    ['-f', '-s', '-x'].includes(argv[1]) &&
    argv.length === 3
  ) {
    const p = path_of(argv[2], cwd);
    if (p) yield ['inspect', p];
  } else if (argv[0] === 'sed' && argv[1] === '-i' && argv.length === 4) {
    const p = path_of(argv[3], cwd);
    if (p) yield ['edit', p];
  } else {
    let target = null;
    if (
      argv.length === 2 &&
      ['pytest', 'python', 'python3', 'bash', 'sh', 'node'].includes(argv[0])
    )
      target = argv[1].startsWith('-') ? null : argv[1];
    else if (
      argv.length === 4 &&
      ['python', 'python3'].includes(argv[0]) &&
      argv[1] === '-m' &&
      argv[2] === 'pytest'
    )
      target = argv[3];
    const p = path_of(target, cwd);
    if (p) yield ['verify', p];
  }
}
module.exports = {
  empty_result_wrapper,
  goal_artifacts,
  path_of,
  arguments: arguments_,
  file_actions,
};

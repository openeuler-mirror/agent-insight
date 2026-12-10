'use strict';
const fs = require('node:fs');
const path = require('node:path');
const isObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const truth = (value) =>
  value !== null &&
  value !== undefined &&
  value !== false &&
  value !== 0 &&
  value !== '' &&
  (!Array.isArray(value) || value.length > 0) &&
  (!isObject(value) || Object.keys(value).length > 0);
const str = (value) =>
  value === null || value === undefined
    ? 'None'
    : typeof value === 'boolean'
      ? value
        ? 'True'
        : 'False'
      : typeof value === 'string'
        ? value
        : typeof value === 'object'
          ? repr(value)
          : String(value);
const repr = (value) =>
  typeof value === 'string'
    ? "'" +
      value
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t') +
      "'"
    : Array.isArray(value)
      ? '[' + value.map(repr).join(', ') + ']'
      : isObject(value)
        ? '{' +
          Object.entries(value)
            .map(([k, v]) => repr(k) + ': ' + repr(v))
            .join(', ') +
          '}'
        : str(value);
const slice = (s, start, end) => Array.from(s).slice(start, end).join('');
const casefoldTable = require('./_casefold.json');
const casefold = (value) =>
  Array.from(value, (c) => casefoldTable[c] ?? c).join('');
const len = (value) =>
  typeof value === 'string'
    ? Array.from(value).length
    : (value?.length ?? Object.keys(value ?? {}).length);
const tuple = (values) =>
  '(' + values.map(repr).join(', ') + (values.length === 1 ? ',' : '') + ')';
function json(value, indent) {
  return JSON.stringify(value, null, indent);
}
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, json(value, 2) + '\n');
const lines = (text) =>
  text
    .split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)
    .filter((line, i, all) => i < all.length - 1 || line !== '');
const counter = (values) => {
  const result = Object.create(null);
  for (const value of values) result[value] = (result[value] ?? 0) + 1;
  return result;
};
function compare(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = compare(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
const sorted = (values, key = (x) => x) =>
  [...values].sort((a, b) => compare(key(a), key(b)));
const unique = (values) => [...new Set(values)];
function equal(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (isObject(a) && isObject(b))
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
    );
  return false;
}
function round(value, digits = 0) {
  if (!Number.isFinite(value) || value === 0) return value;
  const sign = value < 0 ? -1 : 1;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0);
  const exp = Number((bits >> 52n) & 2047n);
  let n = (bits & ((1n << 52n) - 1n)) | (exp ? 1n << 52n : 0n),
    d = 1n;
  const power = (exp || 1) - 1075;
  if (power >= 0) n <<= BigInt(power);
  else d <<= BigInt(-power);
  if (digits >= 0) n *= 10n ** BigInt(digits);
  else d *= 10n ** BigInt(-digits);
  let q = n / d;
  const r = n % d;
  if (r * 2n > d || (r * 2n === d && q % 2n)) q++;
  return Number((sign < 0 ? '-' : '') + q.toString() + 'e' + -digits);
}
/** Translate the Python regex character classes used by the retained reference implementation. */
function rx(source, flags = '') {
  source = source.replace(/^\(\?([ims]+)\)/, (_, f) => {
    flags += f;
    return '';
  });
  let out = '',
    inClass = false;
  const word = '[\\p{L}\\p{N}_]';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') {
      const next = source[++i];
      if (next === 'w') out += inClass ? '\\p{L}\\p{N}_' : word;
      else if (next === 'W') out += '[^\\p{L}\\p{N}_]';
      else if (next === 'b' && !inClass)
        out +=
          '(?:(?<!' +
          word +
          ')(?=' +
          word +
          ')|(?<=' +
          word +
          ')(?!' +
          word +
          '))';
      else if (next === 's')
        out += inClass ? '\\s\\x1c-\\x1f' : '[\\s\\x1c-\\x1f]';
      else if (next === 'Z') out += '$(?![\\s\\S])';
      else out += '\\' + next;
    } else if (c === '[') {
      inClass = true;
      out += c;
    } else if (c === ']') {
      inClass = false;
      out += c;
    } else if (c === '.' && !inClass)
      out += flags.includes('s') ? '[\\s\\S]' : '[^\\n]';
    else if (c === '^' && !inClass && flags.includes('m'))
      out += '(?:(?<=\\n)|^)';
    else if (c === '$' && !inClass)
      out += flags.includes('m')
        ? '(?=\\n|$(?![\\s\\S]))'
        : '(?=\\n?$(?![\\s\\S]))';
    else out += c;
  }
  return new RegExp(
    out,
    [...new Set(flags.replace(/[ms]/g, '') + 'u')].join('')
  );
}
const match = (pattern, text) => {
  pattern.lastIndex = 0;
  return pattern.exec(text);
};
const fullmatch = (pattern, text) => {
  const m = match(pattern, text);
  return m && m.index === 0 && m[0].length === text.length ? m : null;
};
// Match decimal step selectors without accepting JavaScript hexadecimal or fractional syntax.
function integer(value) {
  const text = String(value).trim();
  if (!/^[+-]?[0-9](?:_?[0-9])*$/.test(text))
    fail('invalid literal for int() with base 10: ' + repr(text));
  return Number(text.replaceAll('_', ''));
}
function main(run) {
  try {
    if (process.argv.slice(2).some((a) => a === '--help' || a === '-h')) {
      const name = path.basename(process.argv[1], '.js'),
        sub =
          name === 'trajectory'
            ? process.argv[3]
            : name === 'fault_modes'
              ? process.argv
                  .slice(2)
                  .find((a) =>
                    [
                      'list',
                      'brief',
                      'show',
                      'routing',
                      'signals',
                      'check',
                      'rules',
                      'suggest',
                    ].includes(a)
                  )
              : null;
      const help = require('./_help.json');
      process.stdout.write(
        help[name + ' ' + sub] ?? help[name] ?? 'usage: ' + name + '.js\n'
      );
      return;
    }
    const code = run();
    if (typeof code === 'number') process.exitCode = code;
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode ?? 1;
  }
}
function fail(message, exitCode = 1) {
  const error = new Error(message);
  error.exitCode = exitCode;
  throw error;
}
module.exports = {
  fs,
  path,
  isObject,
  truth,
  str,
  repr,
  slice,
  casefold,
  len,
  tuple,
  json,
  read,
  write,
  lines,
  counter,
  compare,
  sorted,
  unique,
  equal,
  round,
  integer,
  rx,
  match,
  fullmatch,
  main,
  fail,
};

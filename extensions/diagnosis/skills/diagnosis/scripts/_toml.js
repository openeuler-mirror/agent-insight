'use strict';
// fm/3 resources use TOML strings, scalars, arrays, inline tables and nested table arrays.
// Parsing is local to the Skill; no Node package or external interpreter is required.
function parse(text) {
  text = text.replace(/\r\n/g, '\n');
  const declared = new WeakSet(),
    sealed = new WeakSet(),
    tableArrays = new WeakSet();
  let i = 0,
    line = 1;
  const root = Object.create(null);
  let table = root;
  const error = (message) => {
    throw new SyntaxError(message + ' (line ' + line + ')');
  };
  const advance = () => {
    const c = text[i++];
    if (c === '\n') line++;
    return c;
  };
  function space(newlines = true) {
    for (;;) {
      while (
        i < text.length &&
        (/[ \t\r]/.test(text[i]) || (newlines && text[i] === '\n'))
      )
        advance();
      if (text[i] === '#') {
        while (i < text.length && text[i] !== '\n') advance();
        if (newlines) continue;
      }
      return;
    }
  }
  function string() {
    const quote = advance(),
      triple = text.slice(i, i + 2) === quote + quote;
    let result = '';
    if (triple) {
      i += 2;
      if (text[i] === '\r' && text[i + 1] === '\n') i++;
      if (text[i] === '\n') advance();
    }
    while (i < text.length) {
      if (text[i] === quote) {
        if (!triple) {
          i++;
          return result;
        }
        let n = 0;
        while (text[i + n] === quote) n++;
        if (n >= 3) {
          if (n > 5) error('Invalid string delimiter');
          result += quote.repeat(n - 3);
          i += n;
          return result;
        }
      }
      const c = advance();
      if (/[\x00-\x08\x0b-\x1f\x7f]/.test(c))
        error('Invalid control character');
      if (!triple && (c === '\n' || c === '\r')) error('Unterminated string');
      if (c === '\\' && quote === '"') {
        if (triple && /[ \t\r\n]/.test(text[i] ?? '')) {
          let sawNewline = false;
          while (i < text.length && /[ \t\r\n]/.test(text[i])) {
            if (advance() === '\n') sawNewline = true;
          }
          if (!sawNewline) error('Invalid line continuation');
          continue;
        }
        const esc = advance(),
          mapped = {
            b: '\b',
            t: '\t',
            n: '\n',
            f: '\f',
            r: '\r',
            '"': '"',
            '\\': '\\',
          };
        if (esc === 'u' || esc === 'U') {
          const count = esc === 'u' ? 4 : 8,
            hex = text.slice(i, i + count);
          if (!new RegExp('^[0-9a-fA-F]{' + count + '}$').test(hex))
            error('Invalid Unicode escape');
          const cp = parseInt(hex, 16);
          if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))
            error('Invalid Unicode code point');
          result += String.fromCodePoint(cp);
          i += count;
        } else if (Object.hasOwn(mapped, esc)) result += mapped[esc];
        else error('Invalid escape');
      } else result += c;
    }
    error('Unterminated string');
  }
  function keys(stop) {
    const names = [];
    for (;;) {
      space(false);
      let key;
      if (text[i] === '"' || text[i] === "'") key = string();
      else {
        const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i));
        if (!m) error('Invalid key');
        key = m[0];
        i += key.length;
      }
      names.push(key);
      space(false);
      if (text[i] !== '.') break;
      i++;
    }
    if (stop && text[i] !== stop) error('Expected ' + stop);
    return names;
  }
  function assign(obj, names, v) {
    for (const key of names.slice(0, -1)) {
      if (!Object.hasOwn(obj, key)) obj[key] = Object.create(null);
      if (!obj[key] || Array.isArray(obj[key]) || typeof obj[key] !== 'object')
        error('Invalid dotted key');
      obj = obj[key];
      if (sealed.has(obj)) error('Cannot extend inline table');
      declared.add(obj);
    }
    const last = names.at(-1);
    if (Object.hasOwn(obj, last)) error('Duplicate key');
    obj[last] = v;
  }
  function value() {
    space(false);
    const c = text[i];
    if (c === '"' || c === "'") return string();
    if (c === '[') {
      i++;
      const list = [];
      space();
      while (text[i] !== ']') {
        list.push(value());
        space();
        if (text[i] !== ',') break;
        i++;
        space();
      }
      if (advance() !== ']') error('Expected ]');
      return list;
    }
    if (c === '{') {
      i++;
      const obj = Object.create(null);
      space(false);
      if (text[i] === '}') {
        i++;
        sealed.add(obj);
        return obj;
      }
      for (;;) {
        const name = keys('=');
        i++;
        assign(obj, name, value());
        space(false);
        if (text[i] !== ',') break;
        i++;
        space(false);
      }
      if (advance() !== '}') error('Expected }');
      sealed.add(obj);
      return obj;
    }
    const m = /^[^\s,#\]}]+/.exec(text.slice(i));
    if (!m) error('Expected value');
    const token = m[0];
    i += token.length;
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (/^[+-]?(?:inf|nan)$/.test(token))
      return token.endsWith('nan')
        ? NaN
        : token[0] === '-'
          ? -Infinity
          : Infinity;
    if (
      /^[+-]?(?:0|[1-9](?:_?\d)*)$/.test(token) ||
      /^0[xob][0-9a-fA-F](?:_?[0-9a-fA-F])*$/.test(token)
    ) {
      const n = Number(token.replaceAll('_', ''));
      if (Number.isFinite(n)) return n;
    }
    if (
      /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.(?:\d(?:_?\d)*))?(?:[eE][+-]?\d(?:_?\d)*)?$/.test(
        token
      ) &&
      /[.eE]/.test(token)
    )
      return Number(token.replaceAll('_', ''));
    error('Invalid scalar');
  }
  while (i < text.length) {
    space();
    if (i >= text.length) break;
    if (text[i] === '[') {
      i++;
      const array = text[i] === '[';
      if (array) i++;
      const names = keys(']');
      i++;
      if (array && advance() !== ']') error('Expected ]]');
      let obj = root;
      for (const name of names.slice(0, -1)) {
        if (!Object.hasOwn(obj, name)) obj[name] = Object.create(null);
        obj = Array.isArray(obj[name]) ? obj[name].at(-1) : obj[name];
        if (!obj || typeof obj !== 'object' || sealed.has(obj))
          error('Invalid table');
      }
      const last = names.at(-1);
      if (array) {
        if (!Object.hasOwn(obj, last)) {
          obj[last] = [];
          tableArrays.add(obj[last]);
        }
        if (!tableArrays.has(obj[last])) error('Conflicting table');
        table = Object.create(null);
        obj[last].push(table);
      } else {
        if (!Object.hasOwn(obj, last)) obj[last] = Object.create(null);
        table = obj[last];
        if (!table || Array.isArray(table) || typeof table !== 'object')
          error('Conflicting table');
        if (declared.has(table) || sealed.has(table)) error('Duplicate table');
        declared.add(table);
      }
    } else {
      const names = keys('=');
      i++;
      assign(table, names, value());
    }
    space(false);
    if (i < text.length && text[i] !== '\n') error('Unexpected trailing data');
    if (text[i] === '\n') advance();
  }
  return root;
}
module.exports = { parse };

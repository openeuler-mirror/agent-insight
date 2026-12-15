'use strict';
const { fail } = require('./_common');
function parse(
  argv,
  {
    flags = [],
    values = [],
    required = [],
    defaults = {},
    positionals = [],
    choices = {},
    integers = [],
    variadic = null,
  } = {}
) {
  const out = { ...defaults },
    rest = [];
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i];
    if (value === '--') {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (value.startsWith('--')) {
      const eq = value.indexOf('='),
        name = eq < 0 ? value : value.slice(0, eq);
      const matches = [...flags, ...values].filter(
        (k) => k === name || k.startsWith(name)
      );
      const key = [...flags, ...values].includes(name)
        ? name
        : matches.length === 1
          ? matches[0]
          : null;
      if (!key) fail('unrecognized arguments: ' + value, 2);
      if (flags.includes(key)) {
        if (eq >= 0) fail('argument ' + key + ': ignored explicit argument', 2);
        out[key.slice(2).replaceAll('-', '_')] = true;
      } else {
        const v = eq < 0 ? argv[++i] : value.slice(eq + 1);
        if (v === undefined)
          fail('argument ' + key + ': expected one argument', 2);
        out[key.slice(2).replaceAll('-', '_')] = v;
      }
    } else if (value.startsWith('-') && value !== '-' && !/^-\d/.test(value))
      fail('unrecognized arguments: ' + value, 2);
    else rest.push(value);
  }
  if (variadic) out[variadic] = rest.slice(positionals.length);
  if (!variadic && rest.length > positionals.length)
    fail(
      'unrecognized arguments: ' + rest.slice(positionals.length).join(' '),
      2
    );
  for (let i = 0; i < positionals.length; i++) {
    const p = positionals[i];
    if (rest[i] !== undefined) out[p] = rest[i];
    else if (!Object.hasOwn(out, p))
      fail('the following arguments are required: ' + p, 2);
  }
  for (const key of required)
    if (out[key] === undefined)
      fail(
        'the following arguments are required: --' + key.replaceAll('_', '-'),
        2
      );
  for (const key of integers)
    if (out[key] !== undefined) {
      if (!/^[+-]?\d+$/.test(String(out[key])))
        fail('argument --' + key + ': invalid int value: ' + out[key], 2);
      out[key] = Number(out[key]);
    }
  for (const [key, allowed] of Object.entries(choices))
    if (out[key] !== undefined && !allowed.includes(out[key]))
      fail('argument ' + key + ': invalid choice: ' + out[key], 2);
  return out;
}
module.exports = { parse };

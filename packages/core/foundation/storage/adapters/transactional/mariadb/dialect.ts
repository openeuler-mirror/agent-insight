// The statement catalog binds values by number. Translate only catalog SQL; values are bound separately.
const arrayTable = (param: string, column = 'value', alias = 'vals') =>
  `JSON_TABLE(${param}, '$[*]' COLUMNS (${column} VARCHAR(4096) PATH '$')) AS ${alias}`;

export function mariaStatement(source: string): string {
  let sql = source
    .trim()
    .replace(/'(?:''|[^'])*'|\s+/g, (token) => (token.startsWith("'") ? token : ' '))
    .replace(/to_char\((\w+) AT TIME ZONE 'UTC',\s*'YYYY-MM-DD'\)/gi, "DATE_FORMAT($1,'%Y-%m-%d')")
    .replace(/FOR UPDATE OF \w+/gi, 'FOR UPDATE')
    .replace(/\bIS NOT DISTINCT FROM\b/gi, '<=>')
    .replace(/\bCOLLATE "C"/gi, 'COLLATE utf8mb4_nopad_bin')
    .replace(/clock_timestamp\(\)|statement_timestamp\(\)/gi, 'CURRENT_TIMESTAMP(6)')
    .replace(/\(\s*(\$\d+)::integer\s*\*\s*interval '1 (millisecond|second)'\s*\)/gi, (_, p, unit) =>
      unit === 'second' ? `INTERVAL ${p} SECOND` : `INTERVAL (${p} * 1000) MICROSECOND`,
    )
    .replace(/make_interval\(secs\s*=>\s*(\$\d+)::double precision\s*\/\s*1000\)/gi, 'INTERVAL ($1 * 1000) MICROSECOND')
    .replace(/interval '(\d+) (\w+?)s?'/gi, (_, n, unit) => 'INTERVAL ' + n + ' ' + unit)
    .replace(
      /CURRENT_TIMESTAMP\s*\+\s*CASE WHEN (\$\d+)::boolean THEN INTERVAL 10 minute ELSE INTERVAL 8 hour END/gi,
      'TIMESTAMPADD(MINUTE, IF($1,10,480), CURRENT_TIMESTAMP(6))',
    )
    .replace(
      /FROM unnest\((\$\d+)::varchar\[\]\) AS (\w+)\((\w+)\)/gi,
      (_, p, alias, col) => 'FROM ' + arrayTable(p, col, alias),
    )
    .replace(/FROM unnest\((\$\d+)::varchar\[\]\) value/gi, (_, p) => 'FROM ' + arrayTable(p))
    .replace(
      /(SELECT [\d$,\s]*)unnest\((\$\d+)::varchar\[\]\)([\d$,\s]*)(?=ON CONFLICT|$)/gi,
      (_, prefix, p, end) => prefix + 'value' + end + ' FROM ' + arrayTable(p) + ' ',
    )
    .replace(
      /=\s*ANY\(\s*(\$\d+)::(?:text|varchar)\[\]\s*\)/gi,
      (_, p) => ' IN (SELECT value FROM ' + arrayTable(p) + ')',
    )
    .replace(/\bOFFSET (\$\d+) LIMIT (\$\d+)/gi, 'LIMIT $2 OFFSET $1')
    .replace(/\bsplit_part\(([^,]+),\s*(':')\s*,\s*1\)/gi, 'SUBSTRING_INDEX($1,$2,1)')
    .replace(/\bstrpos\(/gi, 'INSTR(')
    .replace(/\bjsonb_array_length\(/gi, 'JSON_LENGTH(')
    .replace(/\bbool_and\(/gi, 'MIN(')
    .replace(/AS (?:bigint|integer)\)/gi, 'AS SIGNED)')
    .replace(/AS varchar(?:\(\d+\))?\)/gi, 'AS CHAR)')
    .replace(/CAST\(created_at AS text\)/gi, "DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.%fZ')")
    .replace(/AS text\)/gi, 'AS CHAR)')
    .replace(/('(?:''|[^'])*')\s*\|\|\s*(\w+\.\w+)/g, 'CONCAT($1,$2)')
    .replace(/AS double precision\)/gi, 'AS DOUBLE)')
    .replace(/(\w+(?:\.\w+)?)(?:::jsonb?)?((?:\s*->>?\s*(?:'[\w-]+'|\d+))+)/gi, (_, col, chain) => {
      const path = [...chain.matchAll(/(->>?)\s*(?:'([\w-]+)'|(\d+))/g)];
      const jsonPath = '$' + path.map(([, , key, index]) => (key ? '."' + key + '"' : '[' + index + ']')).join('');
      return (path.at(-1)?.[1] === '->>' ? 'JSON_VALUE' : 'JSON_EXTRACT') + `(${col}, '${jsonPath}')`;
    })
    .replace(/::(?:double precision|timestamptz|boolean|integer|bigint|varchar|int|text|jsonb?)(?:\[\])?/gi, '')
    .replace(
      /(\$\d+|\b\w+)\s*\|\|\s*('[^']*')(?:\s*\|\|\s*(\$\d+|\w+))?/g,
      (_, left, sep, right) => 'CONCAT(' + [left, sep, right].filter(Boolean).join(',') + ')',
    )
    .replace(/\bAS key\b/gi, 'AS `key`')
    .replace(/\bON CONFLICT\s*\([^)]*\)\s*DO UPDATE SET /gi, 'ON DUPLICATE KEY UPDATE ')
    .replace(/\bexcluded\.(\w+)/gi, 'VALUES($1)');
  const distinct = /^SELECT DISTINCT ON \(([^)]+)\) (.+?) FROM (.+) ORDER BY (.+)$/i.exec(sql);
  if (distinct) {
    const [, group, fields, from, order] = distinct;
    const extras = group.split(/,\s*/).filter((key) => !fields.split(/,\s*/).includes(key.trim()));
    sql = `SELECT ${fields} FROM (SELECT ${[fields, ...extras].join(',')}, ROW_NUMBER() OVER (PARTITION BY ${group} ORDER BY ${order}) AS row_rank FROM ${from}) ranked WHERE row_rank=1 ORDER BY ${group}`;
  }
  return sql;
}

export function mariaBound(sql: string, values: readonly unknown[]) {
  const params: unknown[] = [];
  const text = sql.replace(/'(?:''|[^'])*'|\$(\d+)\b/g, (token, n) => {
    if (!n) return token;
    const value = values[Number(n) - 1];
    params.push(
      value instanceof Date
        ? value.toISOString().slice(0, -1).replace('T', ' ')
        : value instanceof Uint8Array
          ? Buffer.from(value)
          : Array.isArray(value) || (value && typeof value === 'object' && !(value instanceof Date))
            ? JSON.stringify(value)
            : (value ?? null),
    );
    return '?';
  });
  return { text, params };
}

// MariaDB supports INSERT/DELETE RETURNING. For UPDATE, lock and retain the exact key set,
// update each selected row and read its post-update projection on the same connection.
export function returningUpdate(sql: string, keys: readonly string[]) {
  const start = /(?:^|\) )UPDATE (\w+)(?: (\w+))? SET (.+?) (?:FROM .+? )?WHERE (.+) RETURNING (.+)$/i.exec(sql);
  if (!start || !keys.length) throw new Error('Unsupported UPDATE RETURNING statement');
  const [, table, alias, assignments, predicate, fields] = start;
  const source = table + (alias ? ' ' + alias : '');
  const keyList = (prefix: string) => keys.map((k) => prefix + '`' + k + '`').join(',');
  const primaryFilter = keys.map((k) => (alias ? alias + '.' : '') + '`' + k + '`=?').join(' AND ');
  const candidate =
    /^WITH \w+ AS \(\s*(SELECT .+?)\s*\) UPDATE /i.exec(sql)?.[1] ??
    /\(\s*(SELECT .+? ORDER BY .+? LIMIT 1(?: FOR UPDATE SKIP LOCKED)?)\s*\)/i.exec(predicate)?.[1];
  let from = 'FROM ' + source;
  let select: string;
  if (candidate) {
    const clauses = candidate
      .slice(candidate.toUpperCase().indexOf(' FROM ') + 1)
      .replace(/ FOR UPDATE(?: SKIP LOCKED)?$/i, '');
    const joined = clauses.match(/^FROM (.+? JOIN .+?) WHERE /i);
    const qualifier = joined && alias ? alias + '.' : '';
    select = 'SELECT ' + keyList(qualifier) + ' ' + clauses + ' FOR UPDATE SKIP LOCKED';
    if (joined) from = 'FROM ' + joined[1];
  } else
    select = 'SELECT ' + keyList(alias ? alias + '.' : '') + ' FROM ' + source + ' WHERE ' + predicate + ' FOR UPDATE';
  return {
    select,
    update: 'UPDATE ' + source + ' SET ' + assignments + ' WHERE ' + primaryFilter,
    read: 'SELECT ' + fields + ' ' + from + ' WHERE ' + primaryFilter,
  };
}

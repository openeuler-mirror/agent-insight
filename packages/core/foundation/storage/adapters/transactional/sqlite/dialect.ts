const milliseconds = { millisecond: 1, second: 1000, minute: 60000, hour: 3600000, day: 86400000 } as const;
type Unit = keyof typeof milliseconds;
const timestamp = /\b(?:clock_timestamp\(\)|statement_timestamp\(\)|CURRENT_TIMESTAMP)/gi;

// The portable operation catalog uses numbered parameters and a bounded set of PostgreSQL expressions.
export function sqliteStatement(name: string, source: string): string {
  let sql = source;
  if (name === 'evaluation.task-append-view') {
    sql = sql.replace(/\(view_json::jsonb \|\| jsonb_build_array\([\s\S]+?\)\)::text/,
      "json_insert(view_json, '$[#]', json_set(json($5), '$.sequence', json_array_length(view_json)+1))");
  } else if (name === 'fault.worker.heartbeat') {
    sql = sql.replace("(EXCLUDED.inventory_json::jsonb ? 'inventory')", "json_type(EXCLUDED.inventory_json, '$.inventory') IS NOT NULL")
      .replace('(foundation_fault_workers.inventory_json::jsonb || EXCLUDED.inventory_json::jsonb)::text',
        'json_patch(foundation_fault_workers.inventory_json, EXCLUDED.inventory_json)');
  } else if (name === 'benchmark.experiment-baseline') {
    sql = sql.replace(/(record_json::jsonb->'experiment'->'plan'->'caseIds') @> \$9::jsonb/,
      'NOT EXISTS (SELECT 1 FROM json_each($9) requested WHERE requested.value NOT IN (SELECT value FROM json_each($1)))')
      .replace('record_json::jsonb->\'experiment\'->\'plan\'->\'dataset\'=$5::jsonb', "json(record_json->'experiment'->'plan'->'dataset')=json($5)");
  } else if (name === 'evaluation.experiment-baseline-candidates') {
    sql = sql.replace("jsonb_agg(item->>'id')::text FROM jsonb_array_elements(e.plan_json::jsonb->'cases') AS c(item)",
      "json_group_array(value->>'id') FROM json_each(e.plan_json->'cases')");
  } else if (name === 'evaluation.experiment-baseline-scores') {
    sql = sql.replace("jsonb_array_elements(e.results_json::jsonb) AS r(result)", "json_each(e.results_json) AS r")
      .replace(/\bresult->/g, 'r.value->');
  } else if (name === 'evaluation.external-score-save') {
    sql = sql.replace(/item\.value::double precision FROM json_each_text\(\$2::json\) item\s+ON CONFLICT/,
      "CAST(item.value AS REAL) FROM json_each($2) item WHERE true ON CONFLICT");
  }
  if (name === 'evaluation.experiment-watch-claim') {
    sql = sql.replace('RETURNING w.owner_id,w.experiment_id,w.enabled_at,w.scan_cursor,e.plan_json', `
      RETURNING owner_id,experiment_id,enabled_at,scan_cursor,
        (SELECT e.plan_json FROM evaluation_experiments e
          WHERE (e.project_id,e.workspace_id,e.owner_id,e.experiment_id)=(
            evaluation_experiment_watches.project_id,evaluation_experiment_watches.workspace_id,
            evaluation_experiment_watches.owner_id,evaluation_experiment_watches.experiment_id)) AS plan_json`);
  }
  if (name === 'usage.days') {
    sql = sql.replace("to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD')", 'substr(occurred_at,1,10)');
  }
  if (name.startsWith('fault.')) {
    sql = sql.replace(/EXTRACT\(EPOCH FROM statement_timestamp\(\)\)\s*\*\s*1000/gi, 'storage_epoch_ms()')
      .replace(/jsonb_array_elements\((COALESCE\(.*?\))\) AS entry/g, 'json_each($1) AS entry')
      .replace(/\bentry->/g, 'entry.value->')
      .replace("(payload_json->'runs') ? $2", "EXISTS (SELECT 1 FROM json_each(payload_json->'runs') WHERE key=$2)")
      .replace(/(\$\d+)::jsonb->platform/g, "json_extract($1, '$.' || foundation_fault_tasks.platform)")
      .replace(/\bCROSS JOIN LATERAL\b/g, 'CROSS JOIN')
      .replace(/jsonb?_each\(payload_json->'runs'\) AS r\(id,\s*run\)/g, "json_each(payload_json->'runs') AS r")
      .replace(/\br\.run\b/g, 'r.value')
      .replace(/\br\.id\b/g, 'r.key');
  }
  sql = sql
    .replace(/CURRENT_TIMESTAMP\s*\+\s*CASE WHEN (\$\d+)::boolean THEN INTERVAL '10 minutes' ELSE INTERVAL '8 hours' END/gi,
      'storage_time(CASE WHEN $1 THEN 600000 ELSE 28800000 END)')
    .replace(/clock_timestamp\(\)\s*\+\s*\(\s*(\$\d+)::integer\s*\*\s*interval '1 (millisecond|second)'\s*\)/gi,
      (_, parameter, unit: Unit) => `storage_time(${parameter} * ${milliseconds[unit.toLowerCase() as Unit]})`)
    .replace(/clock_timestamp\(\)\s*\+\s*make_interval\(secs\s*=>\s*(\$\d+)::double precision\s*\/\s*1000\)/gi, 'storage_time($1)')
    .replace(/clock_timestamp\(\)\s*([+-])\s*interval '(\d+) (milliseconds?|seconds?|minutes?|hours?|days?)'/gi,
      (_, sign, amount, unit: string) => `storage_time(${sign === '-' ? '-' : ''}${Number(amount) * milliseconds[unit.toLowerCase().replace(/s$/, '') as Unit]})`)
    .replace(timestamp, 'storage_time(0)')
    .replace(/=\s*ANY\(\s*(\$\d+)::(?:varchar|text)\[\]\s*\)/gi, ' IN (SELECT value FROM json_each($1))')
    .replace(/FROM unnest\((\$\d+)::varchar\[\]\) AS candidate\(client_id\)/gi,
      'FROM (SELECT value AS client_id FROM json_each($1)) AS candidate')
    .replace(/ FROM unnest\((\$\d+)::varchar\[\]\) value/gi, ' FROM json_each($1)')
    .replace(/SELECT (\$1), unnest\((\$2)::varchar\[\]\), (\$3)/g, 'SELECT $1, value, $3 FROM json_each($2) WHERE true')
    .replace(/SELECT (\$1,\$2,\$3,\$4),unnest\((\$5)::varchar\[\]\)/g, 'SELECT $1,value FROM json_each($2) WHERE true')
    .replace(/\s+FOR (?:UPDATE|SHARE)(?: OF \w+)?(?: SKIP LOCKED)?\b/gi, '')
    .replace(/\bIS NOT DISTINCT FROM\b/gi, 'IS')
    .replace(/\bIS DISTINCT FROM\b/gi, 'IS NOT')
    .replace(/\bstrpos\(/gi, 'instr(')
    .replace(/\bjsonb_array_length\(/gi, 'json_array_length(')
    .replace(/\b(plan_revision)::varchar\b/gi, 'CAST($1 AS TEXT) AS $1')
    .replace(/([\w.]+|COUNT\([^()]+\)|COALESCE\(MAX\(position\),0\))::(?:varchar|text)(\s+AS\s+\w+)/gi, 'CAST($1 AS TEXT)$2')
    .replace(/\bOFFSET (\$\d+) LIMIT (\$\d+)/gi, 'LIMIT $2 OFFSET $1')
    .replace(/\bCOLLATE "C"/g, 'COLLATE BINARY')
    .replace(/\bLEAST\(/gi, 'min(')
    .replace(/\bGREATEST\(/gi, 'max(')
    .replace(/\bbool_and\(/gi, 'min(')
    .replace(/date_trunc\('minute',\s*storage_time\(0\)\)/gi, "strftime('%Y-%m-%dT%H:%M:00.000Z','now')")
    .replace(/::(?:double precision|timestamptz|boolean|integer|bigint|varchar|int|text|jsonb?)(?:\[\])?\b(?!\w)/gi, '')
    .replace(/\[\](?= IS NULL)/g, '')
    .replace(/([\w.]+->>'(?:autoWatch|stop|cancelled)')\s*=\s*'true'/g, "($1 IN (1, 'true'))")
    .replace(/\bRETURNING\s+([\w.,*\s]+)$/gi, (_, fields: string) => 'RETURNING ' + fields.replace(/\b\w+\./g, ''));
  sql = sql.replace(/\bUPDATE (\w+) (?!SET\b)(\w+)(?=\s+SET)/gi, 'UPDATE $1 AS $2');
  const distinct = /^\s*SELECT DISTINCT ON \(([^)]+)\) ([\s\S]+?) FROM ([\s\S]+) ORDER BY ([\s\S]+)$/i.exec(sql);
  if (distinct) {
    const [, keys, fields, from, order] = distinct;
    const orderOnly = keys.split(',').map(key => key.trim()).filter(key => !fields.split(',').map(field => field.trim()).includes(key));
    sql = `SELECT ${fields} FROM (SELECT ${fields}, ${orderOnly.length ? orderOnly.join(', ') + ', ' : ''}ROW_NUMBER() OVER (PARTITION BY ${keys} ORDER BY ${order}) AS row_rank FROM ${from})
      WHERE row_rank=1 ORDER BY ${keys}`;
  }
  return sql;
}

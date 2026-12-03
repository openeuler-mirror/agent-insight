export const clickhouseArray = (values: readonly string[]) =>
  '[' + values.map(value => "'" + value.replaceAll('\\','\\\\').replaceAll("'", "\\'") + "'").join(',') + ']';

export interface ClickHouseExternalTable {
  readonly structure: string;
  readonly rows: readonly object[];
}

export interface ClickHouseHttp {
  execute(sql: string, parameters?: Record<string, string>, rows?: readonly unknown[],
    external?: Readonly<Record<string, ClickHouseExternalTable>>): Promise<string>;
}

export function createClickHouseHttp(origin: string, database: string, credentials?: { user: string; password: string }, timeoutMs = 10_000): ClickHouseHttp {
  return {
    async execute(sql, parameters = {}, rows, external) {
      const url = new URL(origin);
      url.searchParams.set('database', database);
      for (const [key, value] of Object.entries(parameters)) url.searchParams.set('param_' + key, value);
      const headers = new Headers();
      if (credentials) {
        headers.set('X-ClickHouse-User', credentials.user);
        headers.set('X-ClickHouse-Key', credentials.password);
      }
      let body: string | FormData = rows ? sql + '\n' + rows.map(row => JSON.stringify(row)).join('\n') : sql;
      if (external) {
        if (rows) throw new Error('ClickHouse query cannot combine inserts and external tables');
        const multipart = new FormData();
        url.searchParams.set('query', sql);
        for (const [table, descriptor] of Object.entries(external)) {
          if (!/^[a-z][a-z_]*$/.test(table)) throw new Error('Invalid ClickHouse external table name');
          url.searchParams.set(table + '_format', 'JSONEachRow');
          url.searchParams.set(table + '_structure', descriptor.structure);
          multipart.append(table, new Blob(descriptor.rows.map(row => JSON.stringify(row) + '\n')), table);
        }
        body = multipart;
      }
      const response = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('ClickHouse returned HTTP ' + response.status);
      }
      return response.text();
    },
  };
}

export function createClickHouseReadiness(origin: string, database: string, credentials?: { user: string; password: string }) {
  const client = createClickHouseHttp(origin, database, credentials, 2_000);
  return async () => {
    await client.execute('SELECT span_json FROM observation_spans WHERE 0');
  };
}

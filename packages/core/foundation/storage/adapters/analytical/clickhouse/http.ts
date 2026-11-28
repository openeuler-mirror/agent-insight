export interface ClickHouseHttp {
  execute(sql: string, parameters?: Record<string, string>, rows?: readonly unknown[]): Promise<string>;
}

export function createClickHouseHttp(origin: string, database: string, credentials?: { user: string; password: string }): ClickHouseHttp {
  return {
    async execute(sql, parameters = {}, rows) {
      const url = new URL(origin);
      url.searchParams.set('database', database);
      for (const [key, value] of Object.entries(parameters)) url.searchParams.set('param_' + key, value);
      const headers = new Headers();
      if (credentials) {
        headers.set('X-ClickHouse-User', credentials.user);
        headers.set('X-ClickHouse-Key', credentials.password);
      }
      const body = rows ? sql + '\n' + rows.map(row => JSON.stringify(row)).join('\n') : sql;
      const response = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('ClickHouse returned HTTP ' + response.status);
      }
      return response.text();
    },
  };
}

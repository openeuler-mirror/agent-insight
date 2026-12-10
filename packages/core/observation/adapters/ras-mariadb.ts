// RAS identifiers are bounded to 512 JavaScript UTF-16 code units. UTF-16BE fits the full
// identifier in a 1024-byte index part, including supplementary characters and trailing spaces.
export const mariaRas = {
  encode(parameter: string) { return `CAST(CONVERT(${parameter} USING utf16) AS BINARY)`; },
  text(column: 'task_id' | 'delivery_id') {
    return `CONVERT(CAST(${column} AS CHAR CHARACTER SET utf16) USING utf8mb4) COLLATE utf8mb4_nopad_bin`;
  },
  tasks(parameter: string) {
    return `task_id IN (SELECT CAST(CONVERT(v.id USING utf16) AS BINARY)
      FROM JSON_TABLE(${parameter}, '$[*]' COLUMNS (id VARCHAR(2048) PATH '$')) AS v)`;
  },
};

export function openGaussStatement(sql: string): string {
  return sql
    .replace(/\bON CONFLICT\s*(?:\([\w,\s]+\)\s*)?DO (NOTHING|UPDATE SET)\b/gi,
      (_, action: string) => `ON DUPLICATE KEY UPDATE ${action.toUpperCase() === 'NOTHING' ? 'NOTHING' : ''}`.trimEnd())
    .replace(/make_interval\(secs\s*=>\s*(\$\d+)::double precision\s*\/\s*1000\)/gi,
      "($1::double precision * interval '1 millisecond')");
}

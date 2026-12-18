export const clickhouseArray = (values: readonly string[]) =>
  '[' + values.map(value => "'" + value.replaceAll('\\','\\\\').replaceAll("'", "\\'") + "'").join(',') + ']';

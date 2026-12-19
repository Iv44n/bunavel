/** `prefix` + `table`, qualified with `schema` when one is given. */
export function prefixedTable(prefix: string, table: string, schema?: string): string {
  return schema ? `${schema}.${prefix}${table}` : `${prefix}${table}`;
}

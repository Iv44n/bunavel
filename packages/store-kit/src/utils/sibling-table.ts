/** A table beside `table`, in its schema if it has one: `schema.t` with `_keys` is `schema.t_keys`. */
export function siblingTable(table: string, suffix: string): string {
  const parts = table.split('.');

  return [...parts.slice(0, -1), `${parts.at(-1)!}${suffix}`].join('.');
}

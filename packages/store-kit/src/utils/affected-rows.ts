/** Rows a write statement changed, across adapters (`affectedRows`, else `count`). */
export function affectedRows(result: {
  affectedRows?: number | null;
  count?: number | null;
}): number {
  return Number(result.affectedRows ?? result.count ?? 0);
}

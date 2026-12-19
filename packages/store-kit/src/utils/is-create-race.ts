/** Postgres errors a concurrent `create ... if not exists` from another instance can raise. */
const CREATE_RACE = new Set(['23505', '42P07', '42710']);

/** Whether a DDL statement lost a creation race to another instance (worth retrying). */
export function isCreateRace(error: unknown): boolean {
  return CREATE_RACE.has(String((error as { errno?: unknown } | null)?.errno));
}

import type { InstanceRecord, JournalRecord } from '../interfaces/records.interface';
import { decodeJournal } from './rows';

type Row = Record<string, unknown>;

/**
 * @internal A leased instance with its journal as of the claim, or, when its stored state can't
 * be read (a row that doesn't decode), its id and lease token and why: the worker hands it back
 * and logs, and the other instances of the claim run.
 */
export type ClaimedInstance =
  | { record: InstanceRecord; journal: JournalRecord[] }
  | { id: string; token: string; error: unknown };

/**
 * The leased rows whose journal must be read: an instance's first execution (its `executions`
 * now 1) has none, since only an execution (holding its lease) writes journal entries.
 */
export function journalIds(rows: Row[]): string[] {
  return rows.filter((r) => Number(r.executions) > 1).map((r) => String(r.id));
}

/**
 * Decode each leased instance and its journal on its own: one bad row fails only its instance.
 * `journal` is omitted when the caller doesn't want journals (each gets an empty one).
 */
export function decodeClaimed(
  rows: Array<{ id: string; token: string; decode: () => InstanceRecord }>,
  journal: Row[] | undefined,
): ClaimedInstance[] {
  const byId = new Map<string, Row[]>();

  for (const row of journal ?? []) {
    const id = String(row.instance_id);
    const list = byId.get(id);

    if (list) list.push(row);
    else byId.set(id, [row]);
  }

  return rows.map(({ id, token, decode }) => {
    try {
      return { record: decode(), journal: (byId.get(id) ?? []).map(decodeJournal) };
    } catch (error) {
      return { id, token, error };
    }
  });
}

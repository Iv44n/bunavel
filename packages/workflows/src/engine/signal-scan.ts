import type { JournalRecord, SignalRecord } from '../interfaces/records.interface';
import { SIGNAL_PAGE } from '../store/journal-statements';
import { HALT, type ExecutionState, type OpResult } from './execution-state';
import type { SignalCondition } from './wait-ops';

/** Pages of pending signals a `match` looks through (`SIGNAL_PAGE` each) before giving up for now. */
export const SIGNAL_SCAN_PAGES = 10;

/**
 * The first pending signal the condition takes, paging through at most `SIGNAL_SCAN_PAGES`
 * pages; `seen` lists the ones its `match` passed over (a later wakeup ignores them).
 */
export async function findSignal(
  s: ExecutionState,
  c: SignalCondition,
): Promise<{ signal: SignalRecord | undefined; seen: string[] }> {
  const seen: string[] = [];
  let after: { createdAt: number; id: string } | undefined;

  for (let page = 0; page < SIGNAL_SCAN_PAGES; page++) {
    const list = await s.host.store.journal.pending(s.id, c.name, c.key, after);

    for (const sig of list) {
      if (!c.match) return { signal: sig, seen };

      try {
        if (c.match(sig.payload)) return { signal: sig, seen };
      } catch (error) {
        s.host.options.logger.warn(
          `signal match of "${c.name}" threw; skipping that signal`,
          error,
        );
      }

      seen.push(sig.id);
    }

    if (list.length < SIGNAL_PAGE) break;

    const last = list.at(-1)!;

    after = { createdAt: last.createdAt, id: last.id };
  }

  return { signal: undefined, seen };
}

/** Take the signal (fenced): its value, `lost` to another wait, or HALT. */
export async function take<T>(
  s: ExecutionState,
  sig: SignalRecord,
  done: JournalRecord,
  value: T,
): Promise<OpResult<T> | 'lost'> {
  const r = await s.host.store.journal.consume(s.id, s.token, sig, done, s.now());

  if (r === 'fenced') {
    s.onLeaseLost?.();

    return HALT;
  }

  return r === 'lost' ? 'lost' : { value };
}

import { WorkflowError } from '../errors';
import type { JournalKind, JournalRecord } from '../interfaces/records.interface';

/** Kinds whose names share one namespace (a step and a sleep can't both be "x"). */
const OPS = new Set<JournalKind>(['step', 'sleep', 'signal', 'any', 'child', 'commit']);

/** The journal key of an entry: its namespace and name. */
export function journalKey(kind: JournalKind, name: string): string {
  return `${OPS.has(kind) ? 'op' : kind}:${name}`;
}

/**
 * A mistake in the workflow's code or options (a bad duration, a priority out of range, a
 * value JSON can't carry): it fails the instance instead of being retried as a store failure.
 */
export function isDefinitionError(error: unknown): boolean {
  return (
    error instanceof WorkflowError || error instanceof TypeError || error instanceof RangeError
  );
}

/** A journal entry stamped `now`. */
export function newEntry(
  now: number,
  seq: number,
  kind: JournalKind,
  name: string,
  state: JournalRecord['state'],
  extra: Partial<JournalRecord> = {},
): JournalRecord {
  return {
    seq,
    kind,
    name,
    state,
    result: undefined,
    error: undefined,
    attempts: 0,
    wakeAt: undefined,
    progress: undefined,
    startedAt: now,
    finishedAt: state === 'pending' ? undefined : now,
    ...extra,
  };
}

/** The warning for an operation asked for after its execution ended. */
export function outsideCtx(workflow: string, id: string, kind: JournalKind, name: string): string {
  return `workflow "${workflow}", instance "${id}": ${kind} "${name}" was asked for after the execution ended; run() awaited something outside ctx in a branch. Keep I/O in steps (it isn't run now; the next execution replays it)`;
}

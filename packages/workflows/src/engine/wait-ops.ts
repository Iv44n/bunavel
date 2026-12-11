import { ChildWorkflowFailedError } from '../errors';
import type { JournalRecord, KeyedWait, SignalRecord } from '../interfaces/records.interface';
import type {
  SleepFor,
  WaitCondition,
  WaitForSignalOptions,
} from '../interfaces/workflow-context.interface';
import { checkId, checkKey } from '../utils/identifiers';
import type { serializeError } from '../utils/json';
import { toMs } from '../utils/to-ms';
import { signalName, type WorkflowSignal } from '../workflow-signal';
import { isFinal, MAX_STEP_NAME_LENGTH } from '../workflows.constants';
import type { WorkflowStatus } from '../workflows.types';
import { HALT, type ExecutionState } from './execution-state';
import { findSignal, take } from './signal-scan';

/** @internal The condition objects `signalWait()`, `timer()` and child handles build. */
export interface SignalCondition extends WaitCondition<unknown> {
  readonly kind: 'signal';
  readonly name: string;
  readonly key: string | null;
  readonly match: ((payload: any) => boolean) | undefined;
}
export interface TimerCondition extends WaitCondition<null> {
  readonly kind: 'timer';
  readonly duration: SleepFor;
}
export interface ChildCondition extends WaitCondition<unknown> {
  readonly kind: 'child';
  readonly id: string;
}

/** When a timer started at `from` ends (throws a TypeError/RangeError for a bad duration). */
export function wakeOf(duration: SleepFor, from: number, what: string): number {
  if (typeof duration === 'object' && duration !== null && 'until' in duration) {
    const t = duration.until instanceof Date ? duration.until.getTime() : duration.until;

    if (typeof t !== 'number' || !Number.isFinite(t))
      throw new TypeError(`${what}: until must be a Date or epoch ms`);

    return t;
  }

  return from + toMs(duration as never, what, true);
}

export function signalCondition(
  signal: WorkflowSignal<unknown> | string,
  options: Pick<WaitForSignalOptions<unknown>, 'key' | 'match'> = {},
): SignalCondition {
  if (options.match !== undefined && typeof options.match !== 'function')
    throw new TypeError('signal match must be a function');

  return {
    kind: 'signal',
    name: signalName(signal, 'signal name'),
    key: checkKey(options.key, 'signal key'),
    match: options.match,
  };
}

/** Write one entry; resolves the journaled entry or HALT (lease gone). */
async function persistOne(
  s: ExecutionState,
  e: JournalRecord,
): Promise<JournalRecord | typeof HALT> {
  const stored = await s.persist([e]);

  return stored === HALT ? HALT : stored[0]!;
}

/** `ctx.sleep()`. */
export function sleepOp(s: ExecutionState, name: string, duration: SleepFor): Promise<void> {
  s.guard('sleep');
  checkId(name, 'ctx.sleep() name', MAX_STEP_NAME_LENGTH);
  const fresh = wakeOf(duration, s.now(), `ctx.sleep("${name}")`); // checked now, in run()
  const slot = s.claim('sleep', name);

  if (!slot) return s.halt();

  const { seq, entry } = slot;

  if (entry?.state === 'done') return Promise.resolve();

  if (s.mode === 'unwind') return s.halt();

  const startedAt = entry?.startedAt ?? s.now();
  const wakeAt = entry?.wakeAt ?? fresh;

  if (wakeAt <= s.now())
    return s.track(async () => {
      const e = await persistOne(s, s.entry(seq, 'sleep', name, 'done', { startedAt, wakeAt }));

      return e === HALT ? HALT : { value: undefined };
    });

  if (!entry) s.pending.push(s.entry(seq, 'sleep', name, 'pending', { startedAt, wakeAt }));

  s.suspendUntil(wakeAt);

  return s.halt();
}

/** `ctx.waitForSignal()`. */
export function waitForSignalOp<T>(
  s: ExecutionState,
  signal: WorkflowSignal<T> | string,
  options: WaitForSignalOptions<T> = {},
): Promise<T | null> {
  s.guard('waitForSignal');
  const c = signalCondition(
    signal as WorkflowSignal<unknown> | string,
    options as WaitForSignalOptions<unknown>,
  );
  const what = `waitForSignal("${c.name}") timeout`;

  if (options.timeout !== undefined) wakeOf(options.timeout, 0, what);

  const name =
    options.name === undefined
      ? s.autoName(c.key === null ? `signal:${c.name}` : `signal:${c.name}:${c.key}`)
      : checkId(options.name, 'waitForSignal name', MAX_STEP_NAME_LENGTH);
  const slot = s.claim('signal', name);

  if (!slot) return s.halt();

  const { seq, entry } = slot;

  if (entry?.state === 'done') return Promise.resolve((entry.result ?? null) as T | null);

  if (s.mode === 'unwind') return s.halt();

  const startedAt = entry?.startedAt ?? s.now();
  const deadline =
    options.timeout === undefined ? undefined : wakeOf(options.timeout, startedAt, what);

  return s.track<T | null>(async () => {
    let seen: string[] = [];

    for (let tries = 0; tries < 5; tries++) {
      const found = await findSignal(s, c);

      seen = found.seen;

      if (!found.signal) break;

      const payload = (found.signal.payload ?? null) as T | null;
      const done = s.entry(seq, 'signal', name, 'done', {
        startedAt,
        result: found.signal.payload,
      });
      const r = await take(s, found.signal, done, payload);

      if (r !== 'lost') return r;
    }

    if (deadline !== undefined && deadline <= s.now()) {
      const e = await persistOne(
        s,
        s.entry(seq, 'signal', name, 'done', { startedAt, wakeAt: deadline, result: null }),
      );

      return e === HALT ? HALT : { value: (e.result ?? null) as T | null };
    }

    if (!entry)
      s.pending.push(s.entry(seq, 'signal', name, 'pending', { startedAt, wakeAt: deadline }));

    if (c.key !== null) s.keyedWaits.push({ name: c.name, key: c.key, seen });

    s.suspendUntil(deadline);

    return HALT;
  });
}

interface Occurred {
  key: string;
  at: number;
  index: number;
  signal?: SignalRecord;
  child?: {
    id: string;
    status: WorkflowStatus;
    output: unknown;
    error: ReturnType<typeof serializeError> | undefined;
  };
}

type AnyResult = { key: string; value: unknown };

/** `ctx.waitForAny()`: the earliest condition to occur (ties: declaration order). */
export function waitForAnyOp(
  s: ExecutionState,
  name: string,
  conditions: Record<string, WaitCondition<unknown>>,
): Promise<AnyResult> {
  s.guard('waitForAny');
  checkId(name, 'waitForAny name', MAX_STEP_NAME_LENGTH);
  const list = Object.entries(conditions ?? {});

  if (list.length === 0) throw new TypeError(`waitForAny("${name}") needs at least one condition`);

  const timerWhat = (key: string) => `waitForAny("${name}") timer "${key}"`;

  for (const [key, cond] of list) {
    if (cond?.kind === 'timer') wakeOf((cond as TimerCondition).duration, 0, timerWhat(key));
    else if (cond?.kind !== 'signal' && cond?.kind !== 'child')
      throw new TypeError(
        `waitForAny("${name}"): "${key}" isn't a signalWait(), timer() or child handle`,
      );
  }

  const slot = s.claim('any', name);

  if (!slot) return s.halt();

  const { seq, entry } = slot;

  if (entry?.state === 'done') return Promise.resolve(entry.result as AnyResult);

  if (entry?.state === 'failed') return Promise.reject(childFailure(entry));

  if (s.mode === 'unwind') return s.halt();

  const startedAt = entry?.startedAt ?? s.now();

  return s.track<AnyResult>(async () => {
    const now = s.now();
    const occurred: Occurred[] = [];
    let wakeAt: number | undefined;
    // Every keyed condition keeps its waits row while suspended, whatever happened this time.
    const keyed: KeyedWait[] = [];

    for (const [index, [key, cond]] of list.entries()) {
      if (cond.kind === 'timer') {
        const at = wakeOf((cond as TimerCondition).duration, startedAt, timerWhat(key));

        if (at <= now) occurred.push({ key, at, index });
        else wakeAt = wakeAt === undefined ? at : Math.min(wakeAt, at);
      } else if (cond.kind === 'child') {
        const id = (cond as ChildCondition).id;
        const rec = await s.host.store.getInstance(id);

        if (!rec || isFinal(rec.status))
          occurred.push({
            key,
            index,
            at: rec?.finishedAt ?? now,
            child: {
              id,
              status: rec?.status ?? 'cancelled',
              output: rec?.output,
              error: rec?.error,
            },
          });
      } else {
        const c = cond as SignalCondition;
        const found = await findSignal(s, c);

        if (found.signal)
          occurred.push({ key, index, at: found.signal.createdAt, signal: found.signal });

        if (c.key !== null) keyed.push({ name: c.name, key: c.key, seen: found.seen });
      }
    }

    occurred.sort((a, b) => a.at - b.at || a.index - b.index);

    for (const o of occurred) {
      if (o.signal) {
        const result = { key: o.key, value: o.signal.payload ?? null };
        const r = await take(
          s,
          o.signal,
          s.entry(seq, 'any', name, 'done', { startedAt, result }),
          result,
        );

        if (r !== 'lost') return r;

        continue;
      }

      if (o.child && o.child.status !== 'completed') {
        const e = await persistOne(
          s,
          s.entry(seq, 'any', name, 'failed', {
            startedAt,
            result: { key: o.key, childId: o.child.id, status: o.child.status },
            error: o.child.error,
          }),
        );

        if (e === HALT) return HALT;

        return e.state === 'done' ? { value: e.result as AnyResult } : { error: childFailure(e) };
      }

      const result = { key: o.key, value: o.child ? (o.child.output ?? null) : null };
      const e = await persistOne(s, s.entry(seq, 'any', name, 'done', { startedAt, result }));

      if (e === HALT) return HALT;

      return e.state === 'done' ? { value: e.result as AnyResult } : { error: childFailure(e) };
    }

    if (!entry) s.pending.push(s.entry(seq, 'any', name, 'pending', { startedAt, wakeAt }));

    s.keyedWaits.push(...keyed);
    s.suspendUntil(wakeAt);

    return HALT;
  });
}

function childFailure(e: JournalRecord): ChildWorkflowFailedError {
  const r = e.result as { childId: string; status: WorkflowStatus };

  return new ChildWorkflowFailedError(r.childId, r.status, e.error);
}

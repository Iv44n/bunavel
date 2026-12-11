import { CallAbort, runInCall } from '@bunavel/core/internal';
import type { InstanceRecord } from '../interfaces/records.interface';
import { CompensationFailedError, WorkflowCancelledError, WorkflowTimeoutError } from '../errors';
import { serializeError } from '../utils/json';
import type { SerializedError, WorkflowStatus } from '../workflows.types';
import { HALT, type ExecutionState } from './execution-state';
import { delayOf, givesUp } from './step-op';

/** Why an instance is unwound instead of run: cancelled, compensating, or past its deadline. */
export function unwindOf(
  r: InstanceRecord,
  now: number,
): { status: WorkflowStatus; reason: SerializedError } | undefined {
  if (r.cancelRequested)
    return {
      status: 'cancelled',
      reason: serializeError(new WorkflowCancelledError(r.cancelReason ?? 'cancelled')),
    };

  if (r.status === 'compensating') {
    // Resumed (or retried after compensation_failed): the reason is what started the unwind.
    const reason = r.error?.original ?? r.error ?? { name: 'Error', message: 'failed' };

    return { status: reason.name === 'WorkflowCancelledError' ? 'cancelled' : 'failed', reason };
  }

  if (r.deadlineAt !== undefined && now >= r.deadlineAt)
    return {
      status: 'failed',
      reason: serializeError(new WorkflowTimeoutError('workflow ran past its timeout')),
    };

  return undefined;
}

/** How an unwind ended. */
export type UnwindResult =
  | { kind: 'done' }
  | { kind: 'retry'; wakeAt: number }
  | { kind: 'failed'; error: CompensationFailedError }
  | { kind: 'aborted' };

/**
 * Run the compensations of steps that finished after the last commit, newest
 * step first (by when it completed, then by order of registration). Each is journaled (kind
 * `compensation`, the step's name) and retried like a step; a retry's backoff suspends the
 * instance (status `compensating`), so it survives a restart.
 */
export async function runCompensations(
  s: ExecutionState,
  reason: SerializedError | undefined,
): Promise<UnwindResult> {
  const commit = s.commit;
  const list = s.compensations
    .map((c, index) => ({ c, index }))
    .filter(
      ({ c, index }) =>
        !commit || c.at > commit.at || (c.at === commit.at && index >= commit.index),
    )
    .sort((a, b) => b.c.at - a.c.at || b.index - a.index)
    .map(({ c }) => c);

  for (const c of list) {
    const entry = s.journal.get(`compensation:${c.name}`);

    if (entry?.state === 'done') continue;

    if (entry?.wakeAt !== undefined && entry.wakeAt > s.now())
      return { kind: 'retry', wakeAt: entry.wakeAt };

    if (s.signal.aborted) return { kind: 'aborted' };

    const attempt = (entry?.attempts ?? 0) + 1;
    const startedAt = entry?.startedAt ?? s.now();
    const controller = new AbortController();
    const onAbort = () => controller.abort(s.signal.reason);

    s.signal.addEventListener('abort', onAbort, { once: true });
    const call = new CallAbort(controller.signal);

    const write = async (state: 'done' | 'failed' | 'pending', extra = {}) => {
      const stored = await s.persist([
        s.entry(c.seq, 'compensation', c.name, state, { attempts: attempt, startedAt, ...extra }),
      ]);

      return stored !== HALT;
    };

    try {
      await runInCall(call, () =>
        Promise.resolve(
          c.fn(c.result, {
            idempotencyKey: `${s.id}:compensate:${c.name}`,
            signal: call.signal,
            attempt,
          }),
        ),
      );
    } catch (error) {
      if (s.signal.aborted) return { kind: 'aborted' };

      const serialized = serializeError(error);

      if (givesUp(c.retry, error, attempt)) {
        if (!(await write('failed', { error: serialized }))) return { kind: 'aborted' };

        return { kind: 'failed', error: new CompensationFailedError(c.name, serialized, reason) };
      }

      const wakeAt = s.now() + delayOf(c.retry, attempt, error, `compensation of "${c.name}"`);

      if (!(await write('pending', { wakeAt, error: serialized }))) return { kind: 'aborted' };

      return { kind: 'retry', wakeAt };
    } finally {
      s.signal.removeEventListener('abort', onAbort);
    }

    if (!(await write('done'))) return { kind: 'aborted' };
  }

  return { kind: 'done' };
}

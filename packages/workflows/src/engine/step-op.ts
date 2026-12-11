import { CallAbort, runInCall } from '@bunavel/core/internal';
import {
  NonRetryableStepError,
  StepFailedError,
  StepHeartbeatTimeoutError,
  StepTimeoutError,
  WorkflowDefinitionError,
} from '../errors';
import type { JournalRecord } from '../interfaces/records.interface';
import type { ResolvedRetry } from '../interfaces/resolved-options.interface';
import type { StepContext, StepOptions } from '../interfaces/step-options.interface';
import { checkId } from '../utils/identifiers';
import { roundTrip, serializeError } from '../utils/json';
import { resolveRetry } from '../utils/retry';
import { longTimeout } from '../utils/timers';
import { toMs } from '../utils/to-ms';
import { MAX_STEP_NAME_LENGTH } from '../workflows.constants';
import { HALT, insideStep, type ExecutionState, type OpResult } from './execution-state';

/** Whether a failed attempt is the last: non-retryable, out of attempts, or `retryIf` said so. */
export function givesUp(retry: ResolvedRetry, error: unknown, attempt: number): boolean {
  if (error instanceof NonRetryableStepError || attempt >= retry.attempts) return true;

  if (!retry.retryIf) return false;

  try {
    return !retry.retryIf(error, attempt);
  } catch {
    return true;
  }
}

/** The retry delay; a backoff function that throws is a definition error (the instance fails). */
export function delayOf(
  retry: ResolvedRetry,
  attempt: number,
  error: unknown,
  what: string,
): number {
  let ms: number;

  try {
    ms = retry.backoff(attempt, error);
  } catch (cause) {
    throw new WorkflowDefinitionError(`${what}: the retry backoff threw`, { cause });
  }

  if (!Number.isFinite(ms) || ms < 0)
    throw new WorkflowDefinitionError(`${what}: the retry backoff returned ${String(ms)}`);

  return Math.round(ms);
}

interface StepLimits {
  timeoutMs: number | undefined;
  heartbeatMs: number | undefined;
}

/** `ctx.step()`: answer from the journal, or run an attempt and journal how it went. */
export function stepOp<T>(
  s: ExecutionState,
  name: string,
  fn: (step: StepContext) => T | Promise<T>,
  options: StepOptions<Awaited<T>> = {},
): Promise<Awaited<T>> {
  s.guard('step');
  checkId(name, 'ctx.step() name', MAX_STEP_NAME_LENGTH);

  if (typeof fn !== 'function') throw new TypeError(`ctx.step("${name}"): fn must be a function`);

  if (options.compensate !== undefined && typeof options.compensate !== 'function')
    throw new TypeError(`ctx.step("${name}"): compensate must be a function`);

  // Options are checked now, in run(): a bad one throws here instead of failing later.
  const retry = resolveRetry(options.retry, s.def.retry, `step "${name}" retry`);
  const limits: StepLimits = {
    timeoutMs:
      options.timeout === undefined ? undefined : toMs(options.timeout, `step "${name}" timeout`),
    heartbeatMs:
      options.heartbeatTimeout === undefined
        ? undefined
        : toMs(options.heartbeatTimeout, `step "${name}" heartbeatTimeout`),
  };
  const slot = s.claim('step', name);

  if (!slot) return s.halt();

  const { seq, entry } = slot;

  if (entry?.state === 'done') {
    register(s, seq, name, entry, options, retry);

    return Promise.resolve(entry.result as Awaited<T>);
  }

  if (entry?.state === 'failed') return Promise.reject(failure(name, entry));

  if (s.mode === 'unwind') return s.halt();

  if (entry?.wakeAt !== undefined && entry.wakeAt > s.now()) {
    s.suspendUntil(entry.wakeAt);

    return s.halt();
  }

  return s.track(() => attemptStep(s, seq, name, fn, options, retry, limits, entry));
}

function failure(name: string, e: JournalRecord): StepFailedError {
  return new StepFailedError(name, e.attempts, e.error ?? { name: 'Error', message: 'failed' });
}

function register(
  s: ExecutionState,
  seq: number,
  name: string,
  e: JournalRecord,
  options: StepOptions<any>,
  retry: ResolvedRetry,
): void {
  if (typeof options.compensate === 'function')
    s.compensations.push({
      name,
      seq,
      at: e.finishedAt ?? e.startedAt,
      result: e.result,
      fn: options.compensate,
      retry,
    });
}

/** The journal's answer after a write: `done` resolves, `failed` rejects. */
function answer<T>(
  s: ExecutionState,
  name: string,
  e: JournalRecord,
  options: StepOptions<any>,
  retry: ResolvedRetry,
  seq: number,
): OpResult<T> {
  if (e.state === 'done') {
    register(s, seq, name, e, options, retry);

    return { value: e.result as T };
  }

  return { error: failure(name, e) };
}

async function attemptStep<T>(
  s: ExecutionState,
  seq: number,
  name: string,
  fn: (step: StepContext) => T | Promise<T>,
  options: StepOptions<Awaited<T>>,
  retry: ResolvedRetry,
  limits: StepLimits,
  entry: JournalRecord | undefined,
): Promise<OpResult<Awaited<T>>> {
  const attempt = (entry?.attempts ?? 0) + 1;
  const startedAt = entry?.startedAt ?? s.now();
  const controller = new AbortController();
  const onAbort = () => controller.abort(s.signal.reason);

  s.signal.addEventListener('abort', onAbort, { once: true });
  // A timeout or lapsed heartbeat fails the attempt now, whether or not fn listens.
  let expire!: (error: Error) => void;
  const expired = new Promise<never>((_, reject) => (expire = reject));

  expired.catch(() => {});

  const fail = (error: Error) => {
    controller.abort(error);
    expire(error);
  };

  const { timeoutMs, heartbeatMs } = limits;
  const cancelTimeout = timeoutMs
    ? longTimeout(
        () => fail(new StepTimeoutError(`step "${name}" took longer than ${timeoutMs}ms`)),
        timeoutMs,
      )
    : undefined;
  let cancelHeartbeat: (() => void) | undefined;
  // Once the attempt settles, late heartbeats (a step that ignored its timeout) are ignored.
  let settled = false;

  const armHeartbeat = () => {
    cancelHeartbeat?.();

    if (heartbeatMs && !settled)
      cancelHeartbeat = longTimeout(
        () =>
          fail(
            new StepHeartbeatTimeoutError(`step "${name}" sent no heartbeat for ${heartbeatMs}ms`),
          ),
        heartbeatMs,
      );
  };

  armHeartbeat();
  let progress = entry?.progress;
  const pendingEntry = (extra: Partial<JournalRecord>) =>
    s.entry(seq, 'step', name, 'pending', {
      attempts: entry?.attempts ?? 0,
      startedAt,
      progress,
      ...extra,
    });
  // The step's signal is its call's: `callSignal()` in services the step calls returns it.
  const call = new CallAbort(controller.signal);
  const stepCtx: StepContext = {
    idempotencyKey: `${s.id}:${name}`,
    signal: call.signal,
    attempt,
    progress: entry?.progress,
    heartbeat: async (value?: unknown) => {
      if (settled) return;

      armHeartbeat();

      if (value === undefined) return;

      progress = roundTrip(value, `step "${name}" heartbeat progress`);
      await s.host.store.journal.heartbeat(s.id, s.token, pendingEntry({ wakeAt: undefined }));
    },
  };
  const t0 = performance.now();
  const run = () => insideStep.run(name, () => runInCall(call, () => Promise.resolve(fn(stepCtx))));
  const instrument = s.host.options.instrumentation?.step;
  let value: Awaited<T>;

  try {
    const work = instrument
      ? instrument({ id: s.id, workflow: s.def.name, step: name, attempt }, run)
      : run();

    value = roundTrip((await Promise.race([work, expired])) as Awaited<T>, `step "${name}" result`);
  } catch (error) {
    cleanup();
    const timedOut =
      error instanceof StepTimeoutError || error instanceof StepHeartbeatTimeoutError;

    // Stopped by the execution (shutdown, cancel, lost lease): not charged, run again later.
    if (s.signal.aborted && !timedOut) return HALT;

    const serialized = serializeError(error);
    const nonSerializable = error instanceof TypeError && /JSON-serializable/.test(error.message);

    if (nonSerializable || givesUp(retry, error, attempt)) {
      const stored = await s.persist([
        s.entry(seq, 'step', name, 'failed', {
          attempts: attempt,
          startedAt,
          error: serialized,
          progress,
        }),
      ]);

      if (stored === HALT) return HALT;

      if (stored[0]!.state === 'failed')
        s.host.events.emit({
          type: 'step.failed',
          id: s.id,
          workflow: s.def.name,
          step: name,
          attempt,
          error: serialized,
        });

      return answer(s, name, stored[0]!, options, retry, seq);
    }

    const delayMs = delayOf(retry, attempt, error, `step "${name}"`);
    const wakeAt = s.now() + delayMs;
    const stored = await s.persist([
      pendingEntry({ attempts: attempt, wakeAt, error: serialized }),
    ]);

    if (stored === HALT) return HALT;

    if (stored[0]!.state !== 'pending') return answer(s, name, stored[0]!, options, retry, seq);

    s.host.events.emit({
      type: 'step.retry-scheduled',
      id: s.id,
      workflow: s.def.name,
      step: name,
      attempt,
      delayMs,
      error: serialized,
    });
    s.suspendUntil(wakeAt);

    return HALT;
  }

  cleanup();
  const stored = await s.persist([
    s.entry(seq, 'step', name, 'done', { attempts: attempt, startedAt, result: value }),
  ]);

  if (stored === HALT) return HALT;

  s.host.events.emit({
    type: 'step.completed',
    id: s.id,
    workflow: s.def.name,
    step: name,
    attempt,
    durationMs: performance.now() - t0,
  });

  return answer(s, name, stored[0]!, options, retry, seq);

  function cleanup(): void {
    settled = true;
    cancelTimeout?.();
    cancelHeartbeat?.();
    s.signal.removeEventListener('abort', onAbort);
  }
}

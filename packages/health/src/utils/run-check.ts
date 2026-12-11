import { runOutsideCall } from '@bunavel/core/internal';
import { HealthCheckError } from '../errors/health-check.error';
import type { HealthCheck, HealthIndicatorDetails } from '../health.types';
import type { HealthCheckContext } from '../interfaces/indicator.interface';
import { describe } from './redact';

/** @internal What one indicator produced, before `details` filtering. */
export interface IndicatorOutcome {
  name: string;
  details: HealthIndicatorDetails;
}

class TimeoutError extends Error {
  constructor(ms: number) {
    super(`timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

interface Slot {
  run: Promise<unknown>;
  startedAt: number;
  /** A caller timed out waiting for it. */
  overdue: boolean;
}

interface Flight {
  /** Runs that haven't settled yet, oldest first. */
  slots: Slot[];
  /** When the newest run that has settled started: stuck runs older than it don't hold back new ones. */
  settledStart: number;
}

/**
 * Single flight: the runs of each check (by object identity) that haven't settled yet. A
 * new check joins the newest run that isn't overdue instead of starting another.
 *
 * Once the pending runs are all overdue (stuck: Bun's S3 and Redis clients can't cancel a
 * request), checks answer STILL_PENDING at once without sending anything, and a fresh run is
 * started only `staleAfter` after the newest stuck one, then 2×, 4× and at most
 * MAX_BACKOFF × that as more get stuck. A fresh run that settles shows recovery, and stuck
 * runs that started before it stop counting, so the next check runs right away. At most
 * MAX_IN_FLIGHT runs per check are ever pending (sockets stay bounded, well under Bun's
 * connection limit) until the oldest stuck ones are dropped by the server or by Bun.
 */
const flights = new WeakMap<HealthCheck, Flight>();

/** @internal Pending runs per check, stuck ones included. */
export const MAX_IN_FLIGHT = 16;

/** @internal The longest wait between fresh runs, as a multiple of `staleAfter`. */
export const MAX_BACKOFF = 8;

/** @internal The message for a check whose previous run is still pending past its timeout. */
export const STILL_PENDING = 'previous check still pending';

/** @internal Options for one run. */
export interface RunOptions {
  /** ms; default for checks without their own. */
  timeout: number;
  /** ms after which an overdue run no longer blocks a fresh one; default 5 × the timeout. */
  staleAfter?: number;
  resolve: HealthCheckContext['resolve'];
}

/** The slot to wait on: a live run to join, a fresh one, or none (answer STILL_PENDING). */
function pickSlot(flight: Flight, staleAfter: number): 'join' | 'start' | 'pending' {
  const { slots, settledStart } = flight;

  if (slots.some((s) => !s.overdue)) return 'join';

  if (slots.length >= MAX_IN_FLIGHT) return 'pending';

  // Stuck runs that a later, settled run has outlived say nothing about the dependency now.
  const stuck = slots.filter((s) => s.startedAt > settledStart);
  const newest = stuck.at(-1);

  if (!newest) return 'start';

  const wait = staleAfter * Math.min(2 ** (stuck.length - 1), MAX_BACKOFF);

  return performance.now() - newest.startedAt >= wait ? 'start' : 'pending';
}

function startRun(
  check: HealthCheck,
  flight: Flight,
  abort: AbortController,
  ms: number,
  resolve: RunOptions['resolve'],
): Slot {
  // Shared by every request that joins it: outside the call that started it, so that call's
  // abort fails none of the others.
  const run = runOutsideCall(() =>
    typeof check === 'function'
      ? Promise.resolve().then(() => check())
      : Promise.resolve().then(() => check.check({ signal: abort.signal, timeout: ms, resolve })),
  );
  const slot: Slot = { run, startedAt: performance.now(), overdue: false };

  flight.slots.push(slot);

  // Frees the slot when the run settles, even long after a timeout. Also keeps a late
  // rejection (a cancelled query) from becoming unhandled.
  const clear = () => {
    const at = flight.slots.indexOf(slot);

    if (at !== -1) flight.slots.splice(at, 1);

    flight.settledStart = Math.max(flight.settledStart, slot.startedAt);
  };

  run.then(clear, clear);

  return slot;
}

/** @internal Runs one check under its timeout. Never throws. */
export async function runCheck(
  check: HealthCheck,
  index: number,
  options: RunOptions,
): Promise<IndicatorOutcome[]> {
  const isIndicator = typeof check !== 'function';
  const name = isIndicator ? check.name : check.name || `check${index}`;
  const ms = (isIndicator ? check.timeout : undefined) ?? options.timeout;
  const staleAfter = options.staleAfter ?? ms * 5;
  let flight = flights.get(check);

  if (!flight) flights.set(check, (flight = { slots: [], settledStart: -Infinity }));

  const pick = pickSlot(flight, staleAfter);

  if (pick === 'pending') return [{ name, details: { status: 'down', message: STILL_PENDING } }];

  let controller: AbortController | undefined;
  const slot =
    pick === 'join'
      ? flight.slots.findLast((s) => !s.overdue)!
      : startRun(check, flight, (controller = new AbortController()), ms, options.resolve);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new TimeoutError(ms);

      slot.overdue = true;
      controller?.abort(error);
      reject(error);
    }, ms);
  });

  try {
    const value = await Promise.race([slot.run, timedOut]);

    if (isIndicator) {
      const data = isPlainObject(value) ? value : {};

      return [{ name, details: { ...data, status: 'up' } }];
    }

    return fromFunction(name, value);
  } catch (error) {
    const data = error instanceof HealthCheckError ? error.data : {};

    return [{ name, details: { ...data, status: 'down', ...describe(error) } }];
  } finally {
    clearTimeout(timer);
  }
}

function fromFunction(name: string, value: unknown): IndicatorOutcome[] {
  if (!isPlainObject(value) || Object.keys(value).length === 0)
    return [
      {
        name,
        details: { status: 'down', message: 'indicator function returned no result' },
      },
    ];

  return Object.entries(value).map(([key, details]) => {
    const status = isPlainObject(details) ? details.status : undefined;

    if (status === 'up' || status === 'down')
      return { name: key, details: details as HealthIndicatorDetails };

    return {
      name: key,
      details: { status: 'down', message: 'indicator returned no "up"/"down" status' },
    };
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

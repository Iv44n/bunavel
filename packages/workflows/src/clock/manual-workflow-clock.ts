import type { WorkflowClock } from '../interfaces/clock.interface';
import { toMs } from '../utils/to-ms';
import type { Duration } from '../workflows.types';

/** The system clock. */
export const systemClock: WorkflowClock = { now: () => Date.now() };

/**
 * A clock that moves only when told: durable sleeps, signal timeouts, retries' backoff and
 * schedules come due on `advance()`, with no real waiting. Starts at 2026-01-01T00:00:00Z.
 *
 *   const clock = new ManualWorkflowClock();
 *   WorkflowsModule.forRoot({ clock, worker: false });
 *   ...
 *   clock.advance('1h');
 *   await app.get(WorkflowWorker).drain();
 */
export class ManualWorkflowClock implements WorkflowClock {
  private current: number;
  private readonly listeners = new Set<() => void>();

  constructor(start: Date | number = Date.UTC(2026, 0, 1)) {
    this.current = typeof start === 'number' ? start : start.getTime();
  }

  now(): number {
    return this.current;
  }

  /** Move forward by `duration` and wake workers. */
  advance(duration: Duration): void {
    this.set(this.current + toMs(duration, 'ManualWorkflowClock.advance()', true));
  }

  /** Jump to `time` (never backwards) and wake workers. */
  set(time: Date | number): void {
    const t = typeof time === 'number' ? time : time.getTime();

    if (t < this.current) throw new RangeError('ManualWorkflowClock: time only moves forward');

    this.current = t;

    for (const listener of this.listeners) listener();
  }

  onAdvance(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }
}

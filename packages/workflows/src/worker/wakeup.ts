import type { SQL } from 'bun';
import type { WorkflowLogger } from '../interfaces/workflow-logger.interface';
import { longTimeout } from '../utils/timers';

/**
 * @internal What an idle worker waits on: its poll interval, a local wake (a start, a signal,
 * an execution ending), a `NOTIFY` on Postgres, or the earliest due time it knows of.
 */
export class Wakeup {
  private waiter: (() => void) | undefined;
  private pending = false;
  private subscription: { unlisten(): Promise<void> } | undefined;

  constructor(private readonly logger: WorkflowLogger) {}

  wake(): void {
    if (this.waiter) this.waiter();
    else this.pending = true;
  }

  /** Wait up to `ms`, or until woken or `signal` aborts. Never rejects. */
  wait(ms: number, signal: AbortSignal): Promise<void> {
    if (this.pending || signal.aborted) {
      this.pending = false;

      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const done = () => {
        cancel();
        signal.removeEventListener('abort', done);

        if (this.waiter === done) this.waiter = undefined;

        resolve();
      };

      const cancel = longTimeout(done, Math.max(0, ms));

      this.waiter = done;
      signal.addEventListener('abort', done, { once: true });
    });
  }

  /** LISTEN on Postgres (one dedicated connection, re-subscribed by Bun after a reconnect). */
  async listen(sql: SQL, channel: string): Promise<void> {
    try {
      this.subscription = await sql.listen(
        channel,
        () => this.wake(),
        () => this.wake(),
      );
    } catch (error) {
      this.logger.warn(`LISTEN ${channel} failed; the worker polls instead`, error);
    }
  }

  async unlisten(): Promise<void> {
    const sub = this.subscription;

    this.subscription = undefined;
    await sub?.unlisten().catch(() => {});
  }
}

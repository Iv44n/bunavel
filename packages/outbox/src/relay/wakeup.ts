import type { SQL } from 'bun';
import type { OutboxLogger } from '../interfaces/outbox-logger.interface';
import { longTimeout } from '../utils/timers';

/**
 * The relay's idle wait: until the poll interval passes, `wake()` is called (a NOTIFY, or
 * `outbox.notify()`), or the signal aborts. A wake while the relay is busy is remembered,
 * so the next wait returns at once instead of missing it.
 */
export class Wakeup {
  private pending = false;
  private resolveWait: (() => void) | undefined;
  private subscription: SQL.ListenSubscription | undefined;

  constructor(private readonly logger: OutboxLogger) {}

  wake(): void {
    if (this.resolveWait) this.resolveWait();
    else this.pending = true;
  }

  wait(ms: number, signal: AbortSignal): Promise<void> {
    if (this.pending || signal.aborted) {
      this.pending = false;

      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const done = () => {
        cancel();
        signal.removeEventListener('abort', done);
        this.resolveWait = undefined;
        this.pending = false;
        resolve();
      };

      const cancel = longTimeout(done, ms);

      signal.addEventListener('abort', done, { once: true });
      this.resolveWait = done;
    });
  }

  /**
   * LISTEN on `channel` (Postgres). Bun keeps one dedicated connection for every listen()
   * of a client, and reconnects it with backoff; notifications sent while it was down are
   * lost, so each (re)subscribe wakes the relay to catch up.
   */
  async listen(sql: SQL, channel: string): Promise<void> {
    if (this.subscription) return;

    try {
      this.subscription = await sql.listen(
        channel,
        () => this.wake(),
        () => this.wake(),
      );
    } catch (error) {
      this.logger.warn(`LISTEN ${channel} failed; the relay polls only`, error);
    }
  }

  async unlisten(): Promise<void> {
    const sub = this.subscription;

    this.subscription = undefined;
    await sub?.unlisten().catch(() => {});
  }
}

import type { OutboxStore } from '../dialects/outbox-store';
import type { ResolvedOutboxOptions } from '../interfaces/resolved-outbox-options.interface';

/**
 * Deletes published rows past `retention.published` (and inbox records past
 * `retention.inbox`, and on MySQL the key-lock rows no pending message uses), at most
 * every `retention.interval`, in batches so no statement holds
 * locks for long. Runs from the relay loop, so with `leader` only the leader sweeps.
 */
export class RetentionSweeper {
  private next = 0;
  private running: Promise<void> | undefined;

  constructor(
    private readonly store: OutboxStore,
    private readonly options: ResolvedOutboxOptions,
  ) {}

  /** Start a sweep in the background if one is due. */
  maybeSweep(): void {
    const now = performance.now();

    if (this.running || now < this.next) return;

    this.next = now + this.options.retention.interval;
    this.running = this.sweep()
      .then(
        () => {},
        (error: unknown) => this.options.logger.warn('outbox retention sweep failed', error),
      )
      .finally(() => {
        this.running = undefined;
      });
  }

  /** The sweep in progress, if any (shutdown waits for it). */
  get pending(): Promise<void> | undefined {
    return this.running;
  }

  async sweep(): Promise<{ published: number; inbox: number; keys: number }> {
    const { published, inbox, batch } = this.options.retention;

    const drain = async (step: () => Promise<number>) => {
      let total = 0;

      for (;;) {
        const n = await step();

        total += n;

        if (n < batch) return total;
      }
    };

    return {
      published:
        published > 0 ? await drain(() => this.store.deletePublished(published, batch)) : 0,
      inbox: inbox !== undefined ? await drain(() => this.store.deleteInbox(inbox, batch)) : 0,
      keys: await drain(() => this.store.deleteUnusedKeys(batch)),
    };
  }
}

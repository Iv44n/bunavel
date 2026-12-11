import { AsyncLocalStorage } from 'node:async_hooks';

/** Thrown when a transaction or write waited longer than `acquireTimeout` for its turn. */
export class AcquireTimeoutError extends Error {
  constructor(dataSource: string, ms: number) {
    super(
      `TypeORM data source "${dataSource}": waited more than ${ms}ms for its turn on the SQLite` +
        ' connection (a transaction in progress has not settled, or is waiting for this call)',
    );
    this.name = 'AcquireTimeoutError';
  }
}

interface Holder {
  /** A transaction begun on the query runner directly: its queries can't be told apart. */
  manual: boolean;
  /** For a manual turn: its transaction has begun, so its end can end the turn. */
  begun?: boolean;
}

/**
 * Turns on a single-connection data source, one at a time and in order: each transaction, and
 * each write or query from outside the one in progress, waits for the one before to settle.
 * The async context that holds the turn (AsyncLocalStorage) runs its queries at once, work it
 * leaves running included, until the turn ends. A transaction begun on the query runner
 * directly (`queryRunner.startTransaction()`) takes a turn too, held until it ends; its
 * queries can't be told from others, so while it is open queries run as in plain TypeORM.
 */
export class Turns {
  private readonly owners = new AsyncLocalStorage<Holder>();
  private tail: Promise<void> = Promise.resolve();
  private holder: Holder | undefined;
  private releaseManual: (() => void) | undefined;

  constructor(
    private readonly label: string,
    private readonly timeout: number,
  ) {}

  /** Whether this async context holds the turn. */
  holds(): boolean {
    const owner = this.owners.getStore();

    return owner !== undefined && owner === this.holder;
  }

  /** Whether a transaction begun on the query runner directly holds the turn. */
  heldManually(): boolean {
    return this.holder?.manual === true;
  }

  /** Runs `fn` holding the turn: at once where it is held, else once the ones before end. */
  async run<R>(fn: () => R | Promise<R>): Promise<R> {
    if (this.holds()) return fn();

    const release = await this.acquire();
    const owner: Holder = { manual: false };

    this.holder = owner;

    try {
      return await this.owners.run(owner, async () => fn());
    } finally {
      this.holder = undefined;
      release();
    }
  }

  /** Queries from outside the turn in progress wait for it; otherwise they run. */
  gate<R>(fn: () => Promise<R>): Promise<R> {
    return this.holder === undefined || this.holds() || this.heldManually() ? fn() : this.run(fn);
  }

  /** Takes a turn for a transaction begun on the query runner, until `endManual()`. */
  async beginManual(): Promise<void> {
    const release = await this.acquire();

    this.holder = { manual: true };
    this.releaseManual = release;
  }

  /** The manual turn's transaction has begun: from now on, its end ends the turn. */
  markBegun(): void {
    if (this.holder?.manual) this.holder.begun = true;
  }

  /**
   * Ends the turn `beginManual()` took, once its transaction has begun (`force` before: it
   * failed to begin). Another query's `release()` in between doesn't end it.
   */
  endManual(force = false): void {
    if (!this.heldManually() || !(force || this.holder!.begun)) return;

    const release = this.releaseManual!;

    this.holder = undefined;
    this.releaseManual = undefined;
    release();
  }

  private acquire(): Promise<() => void> {
    const previous = this.tail;
    const { promise: done, resolve: release } = Promise.withResolvers<void>();

    // The next turn waits for this one, settled either way (a timed-out waiter releases at
    // once when its turn comes). Mapped to undefined so each turn doesn't keep the results
    // (and through them the chain) alive.
    this.tail = Promise.allSettled([previous, done]).then(() => undefined);

    if (!Number.isFinite(this.timeout)) return previous.then(() => () => release());

    let timedOut = false;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        timedOut = true;
        reject(new AcquireTimeoutError(this.label, this.timeout));
      }, this.timeout);

      void previous.then(() => {
        if (timedOut) return release();

        clearTimeout(timer);
        resolve(() => release());
      });
    });
  }
}

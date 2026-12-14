import { AsyncLocalStorage } from 'node:async_hooks';
import {
  currentCall,
  runOutsideCall,
  runOutsideCallKeepingMark,
  guardTransaction,
  type CallScope,
} from '@bunavel/core/internal';
import type { Database } from 'bun:sqlite';
import type { SQL } from 'bun';
import type { DrizzleClientOf, DrizzleDatabase, DrizzleTransactionConfigOf } from './drizzle.types';
import { NoTransactionError, TransactionFinishedError } from './errors';
import type { TransactionOptions } from './interfaces/transaction-options.interface';
import { sqliteTransactionsFor, type SqliteTransactions } from './sqlite-transactions';
import { bunSqlOf } from './utils/bun-sql-of';
import { clientKind } from './utils/client-kind';
import { runHooks } from './utils/run-hooks';

/** @internal One transaction (or savepoint) in progress, as the ALS store. */
export interface TransactionFrame {
  tx: unknown;
  /** Callbacks for the outer commit. A savepoint's move to its parent when it is released. */
  hooks: Array<() => unknown>;
  /** Set once the transaction or savepoint ends: timers started in it must not join it. */
  done: boolean;
  /** The transaction a savepoint is in, or the one `withoutTransaction()` suspended. */
  parent?: TransactionFrame;
  /** `withoutTransaction()` on SQLite, while the outermost transaction is open. */
  suspended?: boolean;
}

/** Whether the outermost transaction the frame is in has ended. */
function rootEnded(frame: TransactionFrame): boolean {
  let f = frame;

  while (f.parent) f = f.parent;

  return f.done;
}

/**
 * The innermost frame that is open and inside open frames only: work left running after a
 * savepoint ended carries on in the transaction around it. None once the outermost ended.
 */
function liveFrame(frame: TransactionFrame): TransactionFrame | undefined {
  let live: TransactionFrame | undefined = frame;

  for (let f: TransactionFrame | undefined = frame; f; f = f.parent) if (f.done) live = f.parent;

  return live;
}

// Each host's transaction lookup, for the database @InjectDrizzle() injects (not public API).
const lookups = new WeakMap<object, () => object | undefined>();

/** @internal The transaction in progress for `host` in this async context, if any. */
export function transactionLookup(host: object): () => object | undefined {
  return lookups.get(host)!;
}

type Begin = (fn: (tx: unknown) => Promise<unknown>, config?: unknown) => Promise<unknown>;

/** `DrizzleTransactionHost` options, from `DrizzleModule.forRoot()`. */
export interface TransactionHostOptions {
  /**
   * SQLite only: how long a transaction may wait for its turn on the one connection, in ms,
   * before it fails naming this host. Default: as long as it takes.
   */
  acquireTimeout?: number;
}

/**
 * Carries a database's transaction through async calls (AsyncLocalStorage). Inside
 * `withTransaction()` or a `@Transactional()` method, `host.tx` is the transaction; anywhere
 * else it is the database. The database injected with `@InjectDrizzle()` follows it too.
 *
 *   class Orders {
 *     private readonly host = inject(getTransactionHostToken<Db>());
 *     place(order: NewOrder) {
 *       return this.host.withTransaction(async () => {
 *         await this.host.tx.insert(orders).values(order); // in the transaction
 *         await this.stock.reserve(order); // uses host.tx too: same transaction
 *       });
 *     }
 *   }
 *
 * Work a transaction starts but doesn't await (a timer, a fire-and-forget call) sees no
 * transaction once it has ended.
 */
export class DrizzleTransactionHost<D = DrizzleDatabase> {
  private readonly als = new AsyncLocalStorage<TransactionFrame>();
  // bun:sqlite's driver runs transactions synchronously, so an async callback would commit at
  // its first await. Those databases get BEGIN/COMMIT around the awaited callback instead,
  // with turns shared by every host on the same Database.
  private readonly sqlite: SqliteTransactions | undefined;
  // Transactions open in any context: none, and the injected database skips the ALS lookup.
  private open = 0;

  constructor(
    readonly name: string,
    readonly db: D,
    private readonly options: TransactionHostOptions = {},
  ) {
    const client = (db as DrizzleDatabase).$client;

    if (clientKind(client) === 'bun-sqlite')
      this.sqlite = sqliteTransactionsFor(client as Database);

    lookups.set(this, () =>
      this.open === 0 ? undefined : (this.live()?.tx as object | undefined),
    );
  }

  /** The transaction in progress in this async context, else the database. */
  get tx(): DrizzleClientOf<D> {
    return (this.live()?.tx ?? this.db) as DrizzleClientOf<D>;
  }

  /** Whether a transaction of this database is in progress in this async context. */
  isTransactionActive(): boolean {
    return this.live() !== undefined;
  }

  /**
   * The Bun.sql handle of the transaction in progress (Bun.sql drivers only), for Bun.sql APIs
   * (`outbox.add()` takes `host.tx` itself). Throws outside a transaction.
   */
  get sql(): SQL {
    const frame = this.live();

    if (!frame) throw new NoTransactionError(this.name, 'host.sql');

    return bunSqlOf(frame.tx);
  }

  /** Runs `fn` in a transaction (joining one in progress, by default); resolves its result. */
  withTransaction<R>(fn: () => R | Promise<R>): Promise<R>;
  withTransaction<R>(
    options: TransactionOptions<DrizzleTransactionConfigOf<D>>,
    fn: () => R | Promise<R>,
  ): Promise<R>;
  withTransaction<R>(
    a: TransactionOptions<DrizzleTransactionConfigOf<D>> | (() => R | Promise<R>),
    b?: () => R | Promise<R>,
  ): Promise<R> {
    const [options, fn] = typeof a === 'function' ? [{}, a] : [a, b!];

    return this.run(options as TransactionOptions, fn);
  }

  /**
   * Runs `fn` with no transaction: `host.tx` is the database in it. On Postgres and MySQL its
   * queries use the pool. On SQLite there is one connection, so its queries still run inside
   * an open transaction, and starting a transaction in it throws (it would wait for the open
   * one forever).
   */
  withoutTransaction<R>(fn: () => R): R {
    const frame = this.live();

    if (!frame || !this.sqlite) return this.als.exit(fn);

    // Refuses transactions only while the outermost one is open: once it ends, work left
    // running here sees no frame at all.
    return this.als.run(
      { tx: undefined, hooks: [], done: false, suspended: true, parent: frame },
      fn,
    );
  }

  /**
   * Runs `fn` once the outermost transaction in progress commits (not on rollback, and not
   * when the savepoint it was added in rolls back), or now outside one. Errors from it reject
   * `withTransaction()` after the commit. Throws in work left running after its transaction
   * ended.
   */
  async afterCommit(fn: () => unknown): Promise<void> {
    const frame = this.als.getStore();

    if (!frame || frame.suspended) return void (await fn());

    const live = liveFrame(frame);

    if (!live)
      throw new TransactionFinishedError(this.name, 'afterCommit() was called after it ended');

    live.hooks.push(fn);
  }

  /** The frame of the transaction in progress, if any (not ended, not suspended). */
  private live(): TransactionFrame | undefined {
    const frame = this.als.getStore();

    return frame && !frame.suspended ? liveFrame(frame) : undefined;
  }

  private async run<R>(options: TransactionOptions, fn: () => R | Promise<R>): Promise<R> {
    // Not cancellable: it runs outside the call, so neither it nor the transactions it reaches
    // answer to the call. Joined to a transaction already open, it still ends with that one.
    if (options.cancellable === false && currentCall() !== undefined)
      return runOutsideCallKeepingMark(() => this.run(options, fn));

    const store = this.als.getStore();

    // Left over from a transaction that ended: start clean, so this call (and its
    // afterCommit callbacks) don't see that frame.
    if (store && rootEnded(store)) return this.als.exit(() => this.run(options, fn));

    if (store?.suspended) throw this.sqliteNested('a transaction inside withoutTransaction()');

    const current = this.live();
    const propagation = options.propagation ?? 'required';

    if (current && propagation !== 'requiresNew' && options.config !== undefined)
      throw new TypeError(
        `DrizzleTransactionHost(${this.name}): config applies only when a transaction starts;` +
          ` this one ${propagation === 'nested' ? 'is a savepoint in' : 'joins'} the one in progress`,
      );

    // The call it runs in: checked before the work starts and before the commit.
    const call = currentCall();

    call?.throwIfAborted();

    if (current && propagation === 'required') return fn();

    if (current && propagation === 'nested') return this.savepoint(current, fn, call);

    if (current && this.sqlite) throw this.sqliteNested('requiresNew inside a transaction');

    const frame: TransactionFrame = { tx: undefined, hooks: [], done: false };

    const enter = (tx: unknown) => {
      frame.tx = tx;

      return this.als.run(frame, () => guardTransaction(call, fn));
    };

    let result: unknown;

    this.open++;

    try {
      result = this.sqlite
        ? await this.sqlite.begin(this.db, enter, options.config, {
            host: this.name,
            timeout: this.options.acquireTimeout,
          })
        : await ((this.db as DrizzleDatabase).transaction as unknown as Begin).call(
            this.db,
            enter,
            options.config,
          );
    } finally {
      frame.done = true;
      this.open--;
    }

    // After the commit, whatever the call does now: they run outside it.
    await runOutsideCall(() => runHooks(frame.hooks));

    return result as R;
  }

  private async savepoint<R>(
    parent: TransactionFrame,
    fn: () => R | Promise<R>,
    call: CallScope | undefined,
  ): Promise<R> {
    const frame: TransactionFrame = { tx: undefined, hooks: [], done: false, parent };

    const enter = (tx: unknown) => {
      frame.tx = tx;

      return this.als.run(frame, () => guardTransaction(call, fn));
    };

    try {
      const result = this.sqlite
        ? await this.sqlite.savepoint(parent.tx, enter)
        : await (parent.tx as { transaction: Begin }).transaction(enter);

      parent.hooks.push(...frame.hooks); // released: its callbacks wait for the outer commit

      return result as R;
    } finally {
      frame.done = true;
    }
  }

  private sqliteNested(what: string): Error {
    return new Error(
      `DrizzleTransactionHost(${this.name}): ${what} can't run on SQLite: it has one` +
        ' connection, so the new transaction would wait for the open one forever',
    );
  }
}

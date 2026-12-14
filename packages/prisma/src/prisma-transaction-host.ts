import { AsyncLocalStorage } from 'node:async_hooks';
import {
  currentCall,
  runOutsideCall,
  runOutsideCallKeepingMark,
  guardTransaction,
  type CallScope,
} from '@bunavel/core/internal';
import type { SQL } from 'bun';
import { bindSqlHandle } from '@bunavel/sql';
import { transactionSlots, type TransactionSlot } from './adapter/transaction-slot';
import { NoTransactionError, TransactionFinishedError } from './errors';
import type { TransactionOptions } from './interfaces/transaction-options.interface';
import type { PrismaClientLike, PrismaClientOf } from './prisma.types';
import { runHooks } from './utils/run-hooks';

/** @internal One transaction (or savepoint) in progress, as the ALS store. */
interface TransactionFrame {
  tx: unknown;
  /** The Bun.sql `sql.begin()` handle under it, on `PrismaBunSql`. */
  sql: SQL | undefined;
  /** Callbacks for the outer commit. A savepoint's move to its parent when it is released. */
  hooks: Array<() => unknown>;
  /** Set once the transaction or savepoint ends: timers started in it must not join it. */
  done: boolean;
  /** The transaction a savepoint is in. */
  parent?: TransactionFrame;
}

// Each host's transaction lookup, for the client @InjectPrisma() injects (not public API).
const lookups = new WeakMap<object, () => object | undefined>();

/** @internal The transaction client in progress for `host` in this async context, if any. */
export function transactionLookup(host: object): () => object | undefined {
  return lookups.get(host)!;
}

type Begin = (fn: (tx: unknown) => Promise<unknown>, config?: unknown) => Promise<unknown>;

function rootEnded(frame: TransactionFrame): boolean {
  let f = frame;

  while (f.parent) f = f.parent;

  return f.done;
}

/** The innermost open frame inside open frames only; none once the outermost ended. */
function liveFrame(frame: TransactionFrame): TransactionFrame | undefined {
  let live: TransactionFrame | undefined = frame;

  for (let f: TransactionFrame | undefined = frame; f; f = f.parent) if (f.done) live = f.parent;

  return live;
}

/**
 * Carries a client's interactive transaction through async calls (AsyncLocalStorage). Inside
 * `withTransaction()` or a `@Transactional()` method, `host.tx` is the transaction client;
 * anywhere else it is the client. The client injected with `@InjectPrisma()` follows it too.
 *
 *   class Orders {
 *     private readonly host = inject(getTransactionHostToken<PrismaClient>());
 *     place(order: OrderInput) {
 *       return this.host.withTransaction(async () => {
 *         await this.host.tx.order.create({ data: order }); // in the transaction
 *         await this.stock.reserve(order); // uses host.tx too: same transaction
 *       });
 *     }
 *   }
 *
 * Work a transaction starts but doesn't await (a timer, a fire-and-forget call) sees no
 * transaction once it has ended.
 */
export class PrismaTransactionHost<P = PrismaClientLike> {
  private readonly als = new AsyncLocalStorage<TransactionFrame>();
  // Transactions open in any context: none, and the injected client skips the ALS lookup.
  private open = 0;

  constructor(
    readonly name: string,
    readonly client: P,
  ) {
    lookups.set(this, () =>
      this.open === 0 ? undefined : (this.live()?.tx as object | undefined),
    );
  }

  /** The transaction in progress in this async context, else the client. */
  get tx(): PrismaClientOf<P> {
    return (this.live()?.tx ?? this.client) as PrismaClientOf<P>;
  }

  /** Whether a transaction of this client is in progress in this async context. */
  isTransactionActive(): boolean {
    return this.live() !== undefined;
  }

  /**
   * The Bun.sql `sql.begin()` handle under the transaction in progress, for Bun.sql APIs, on
   * `PrismaBunSql` (`connection` or `sql`). Throws outside a transaction or on another adapter.
   */
  get sql(): SQL {
    const frame = this.live();

    if (!frame) throw new NoTransactionError(this.name, 'host.sql');

    if (!frame.sql)
      throw new TypeError(
        `PrismaTransactionHost(${this.name}): host.sql needs the client to run on PrismaBunSql` +
          ' (PrismaModule.forRoot({ connection }) or { sql })',
      );

    return frame.sql;
  }

  /** Runs `fn` in a transaction (joining one in progress, by default); resolves its result. */
  withTransaction<R>(fn: () => R | Promise<R>): Promise<R>;
  withTransaction<R>(options: TransactionOptions, fn: () => R | Promise<R>): Promise<R>;
  withTransaction<R>(
    a: TransactionOptions | (() => R | Promise<R>),
    b?: () => R | Promise<R>,
  ): Promise<R> {
    const [options, fn] = typeof a === 'function' ? [{}, a] : [a, b!];

    return this.run(options, fn);
  }

  /** Runs `fn` with no transaction: `host.tx` is the client in it, on the pool. */
  withoutTransaction<R>(fn: () => R): R {
    return this.als.exit(fn);
  }

  /**
   * Runs `fn` once the outermost transaction in progress commits (not on rollback, and not
   * when the savepoint it was added in rolls back), or now outside one. Errors from it reject
   * `withTransaction()` after the commit. Throws in work left running after its transaction
   * ended.
   */
  async afterCommit(fn: () => unknown): Promise<void> {
    const frame = this.als.getStore();

    if (!frame) return void (await fn());

    const live = liveFrame(frame);

    if (!live)
      throw new TransactionFinishedError(this.name, 'afterCommit() was called after it ended');

    live.hooks.push(fn);
  }

  private live(): TransactionFrame | undefined {
    const frame = this.als.getStore();

    return frame ? liveFrame(frame) : undefined;
  }

  private async run<R>(options: TransactionOptions, fn: () => R | Promise<R>): Promise<R> {
    // Not cancellable: it runs outside the call, so neither it nor the transactions it reaches
    // answer to the call. Joined to a transaction already open, it still ends with that one.
    if (options.cancellable === false && currentCall() !== undefined)
      return runOutsideCallKeepingMark(() => this.run(options, fn));

    const store = this.als.getStore();

    // Left over from a transaction that ended: start clean.
    if (store && rootEnded(store)) return this.als.exit(() => this.run(options, fn));

    const current = this.live();
    const propagation = options.propagation ?? 'required';

    if (current && propagation !== 'requiresNew' && options.config !== undefined)
      throw new TypeError(
        `PrismaTransactionHost(${this.name}): config applies only when a transaction starts;` +
          ` this one ${propagation === 'nested' ? 'is a savepoint in' : 'joins'} the one in progress`,
      );

    // The call it runs in: checked before the work starts and before the commit.
    const call = currentCall();

    call?.throwIfAborted();

    if (current && propagation === 'required') return fn();

    if (current && propagation === 'nested') return this.savepoint(current, fn, call);

    const frame: TransactionFrame = { tx: undefined, sql: undefined, hooks: [], done: false };
    const slot: TransactionSlot = {};
    let result: unknown;

    this.open++;

    try {
      result = await transactionSlots.run(slot, () =>
        ((this.client as PrismaClientLike).$transaction as unknown as Begin).call(
          this.client,
          (tx) => this.enter(frame, tx, slot.sql, fn, call),
          options.config,
        ),
      );
    } finally {
      frame.done = true;
      this.open--;
    }

    // After the commit, whatever the call does now: they run outside it.
    await runOutsideCall(() => runHooks(frame.hooks));

    return result as R;
  }

  /** A nested `$transaction()` on the transaction client: Prisma runs it in a savepoint. */
  private async savepoint<R>(
    parent: TransactionFrame,
    fn: () => R | Promise<R>,
    call: CallScope | undefined,
  ): Promise<R> {
    const frame: TransactionFrame = {
      tx: undefined,
      sql: undefined,
      hooks: [],
      done: false,
      parent,
    };

    try {
      const result = await (parent.tx as { $transaction: Begin }).$transaction((tx) =>
        this.enter(frame, tx, parent.sql, fn, call),
      );

      parent.hooks.push(...frame.hooks); // released: its callbacks wait for the outer commit

      return result as R;
    } finally {
      frame.done = true;
    }
  }

  private enter<R>(
    frame: TransactionFrame,
    tx: unknown,
    sql: SQL | undefined,
    fn: () => R | Promise<R>,
    call: CallScope | undefined,
  ): Promise<R> {
    frame.tx = tx;
    frame.sql = sql;

    // Outbox.add(host.tx) and unwrapSql() find Bun's handle under Prisma's transaction.
    if (sql && (typeof tx === 'object' || typeof tx === 'function') && tx !== null)
      bindSqlHandle(tx, sql);

    return this.als.run(frame, () => guardTransaction(call, fn));
  }
}

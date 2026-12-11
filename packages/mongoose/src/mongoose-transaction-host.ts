import { AsyncLocalStorage } from 'node:async_hooks';
import { currentCall, runOutsideCall, runOutsideCallKeepingMark } from '@bunavel/core/internal';
import type { ClientSession, Connection } from 'mongoose';
import { TransactionFinishedError, TransactionsUnsupportedError } from './errors';
import type { TransactionOptions } from './interfaces/transaction-options.interface';
import { runHooks } from './utils/run-hooks';
import { detachSession, storeOf, type MongooseStore } from './utils/session-plugin';

/** @internal One transaction in progress, as the ALS store. */
interface TransactionFrame {
  session: ClientSession | undefined;
  /** Callbacks for the commit; emptied when the driver retries the transaction. */
  hooks: Array<() => unknown>;
  /** Set once the transaction ends: timers started in it must not join it. */
  done: boolean;
  /** The function ended with the transaction aborted by hand. */
  aborted?: boolean;
}

// MongoDB's answer when a standalone server is asked for a transaction.
const STANDALONE =
  /replica set member or mongos|Transaction numbers are only allowed|does not support retryable writes/i;

/**
 * Carries a connection's transaction through async calls (AsyncLocalStorage). Inside
 * `withTransaction()` or a `@Transactional()` method, `host.session` is the transaction's
 * session, and with the module's `transactionAsyncLocalStorage` (the default) every query
 * of the connection's models uses it without `{ session }`.
 *
 *   @Transactional()
 *   async adopt(catId: string, ownerId: string) {
 *     await this.cats.updateOne({ _id: catId }, { owner: ownerId }); // in the transaction
 *     await this.owners.updateOne({ _id: ownerId }, { $inc: { cats: 1 } }); // same one
 *   }
 *
 * Transactions need a replica set or a sharded cluster. MongoDB has no savepoints, so a call
 * inside a transaction joins it or (`requiresNew`) runs one of its own.
 */
export class MongooseTransactionHost {
  private readonly als = new AsyncLocalStorage<TransactionFrame>();

  constructor(
    readonly name: string,
    readonly connection: Connection,
  ) {}

  /** The session of the transaction in progress in this async context, if any. */
  get session(): ClientSession | undefined {
    return this.live()?.session;
  }

  /** Whether a transaction of this connection is in progress in this async context. */
  isTransactionActive(): boolean {
    return this.live() !== undefined;
  }

  /**
   * Runs `fn` in a transaction (joining one in progress, by default); resolves its result.
   * The driver retries `fn` on a transient error, so it may run more than once: keep side
   * effects for `afterCommit()`.
   */
  withTransaction<R>(fn: () => R | Promise<R>): Promise<R>;
  withTransaction<R>(options: TransactionOptions, fn: () => R | Promise<R>): Promise<R>;
  withTransaction<R>(
    a: TransactionOptions | (() => R | Promise<R>),
    b?: () => R | Promise<R>,
  ): Promise<R> {
    const [options, fn] = typeof a === 'function' ? [{}, a] : [a, b!];

    return this.run(options, fn);
  }

  /**
   * Runs `fn` outside any transaction: `host.session` is undefined in it, and Mongoose's
   * AsyncLocalStorage carries no session to its queries, so they run on their own.
   */
  withoutTransaction<R>(fn: () => R): R {
    const mongooseAls = (
      this.connection.base as unknown as {
        transactionAsyncLocalStorage?: { exit<T>(fn: () => T): T };
      }
    ).transactionAsyncLocalStorage;

    return this.als.exit(() => (mongooseAls ? mongooseAls.exit(fn) : fn()));
  }

  /**
   * Runs `fn` once the transaction in progress commits (not on abort, including an
   * `abortTransaction()` of your own), or now outside one.
   * Errors from it reject `withTransaction()` after the commit.
   */
  async afterCommit(fn: () => unknown): Promise<void> {
    const frame = this.als.getStore();

    if (!frame) return void (await fn());

    if (frame.done)
      throw new TransactionFinishedError(this.name, 'afterCommit() was called after it ended');

    frame.hooks.push(fn);
  }

  private live(): TransactionFrame | undefined {
    const frame = this.als.getStore();

    return frame && !frame.done ? frame : undefined;
  }

  private async run<R>(options: TransactionOptions, fn: () => R | Promise<R>): Promise<R> {
    // Not cancellable: it runs outside the call, so neither it nor the transactions it reaches
    // answer to the call. Joined to a transaction already open, it still ends with that one.
    if (options.cancellable === false && currentCall() !== undefined)
      return runOutsideCallKeepingMark(() => this.run(options, fn));

    const store = this.als.getStore();

    if (store?.done) return this.als.exit(() => this.run(options, fn));

    const propagation = options.propagation ?? 'required';
    // The call it runs in: checked before the work starts and before the commit.
    const call = currentCall();

    call?.throwIfAborted();

    if (store && propagation === 'required') {
      if (options.options !== undefined)
        throw new TypeError(
          `MongooseTransactionHost(${this.name}): options apply only when a transaction starts;` +
            ' this one joins the one in progress',
        );

      return fn();
    }

    if (propagation !== 'required' && propagation !== 'requiresNew')
      throw new TypeError(
        `MongooseTransactionHost(${this.name}): propagation "${String(propagation)}" is not` +
          " supported (MongoDB has no savepoints): use 'required' or 'requiresNew'",
      );

    const frame: TransactionFrame = { session: undefined, hooks: [], done: false };
    // Mongoose's own stores, one per attempt: emptied at the end, so work left running sees
    // no session (instead of the ended one).
    const stores: MongooseStore[] = [];
    let result: R;

    try {
      result = (await this.connection.transaction((session) => {
        frame.session = session;
        frame.hooks = []; // a retried attempt starts over
        frame.aborted = false;

        return this.als.run(frame, async () => {
          const mongooseStore = storeOf(this.connection);

          if (mongooseStore) stores.push(mongooseStore);

          const value = await fn();

          // The call was aborted meanwhile: throwing makes the driver abort the transaction.
          call?.throwIfAborted();
          // Aborted by hand (an `abortTransaction()` of the caller's); a commit of its own
          // still runs the afterCommit callbacks.
          const state = (session as unknown as { transaction?: { state?: string } }).transaction
            ?.state;

          frame.aborted = state === 'TRANSACTION_ABORTED';

          return value;
        });
      }, options.options)) as R;
    } catch (error) {
      if (STANDALONE.test((error as Error)?.message ?? ''))
        throw new TransactionsUnsupportedError(this.name, error);

      throw error;
    } finally {
      frame.done = true;

      for (const ended of stores) ended.session = null;

      detachSession(frame.session);
    }

    // After the commit, whatever the call does now: they run outside it.
    if (!frame.aborted) await runOutsideCall(() => runHooks(frame.hooks));

    return result;
  }
}

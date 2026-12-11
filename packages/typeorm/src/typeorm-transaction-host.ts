import { AsyncLocalStorage } from 'node:async_hooks';
import {
  currentCall,
  runOutsideCall,
  runOutsideCallKeepingMark,
  guardTransaction,
  type CallScope,
} from '@bunavel/core/internal';
import type { DataSource, EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { TransactionFinishedError } from './errors';
import type { TransactionOptions } from './interfaces/transaction-options.interface';
import { runHooks } from './utils/run-hooks';
import { isSingleConnection, turnsFor } from './utils/single-connection';
import type { Turns } from './utils/turns';

/** @internal One transaction (or savepoint) in progress, as the ALS store. */
interface TransactionFrame {
  manager: EntityManager | undefined;
  /** Callbacks for the outer commit. A savepoint's move to its parent when it is released. */
  hooks: Array<() => unknown>;
  /** Set once the transaction or savepoint ends: timers started in it must not join it. */
  done: boolean;
  /** The transaction a savepoint is in, or the one `withoutTransaction()` suspended. */
  parent?: TransactionFrame;
  /** `withoutTransaction()` on SQLite, while the outermost transaction is open. */
  suspended?: boolean;
}

/** `TypeOrmTransactionHost` options, from `TypeOrmModule.forRoot()`. */
export interface TransactionHostOptions {
  /**
   * SQLite only: ms a transaction or write may wait for its turn. Default 30000; `Infinity`
   * waits as long as it takes.
   */
  acquireTimeout?: number;
}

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
 * Carries a data source's transaction through async calls (AsyncLocalStorage). Inside
 * `withTransaction()` or a `@Transactional()` method, `host.tx` is the transaction's
 * `EntityManager`; anywhere else it is `dataSource.manager`. Repositories injected with
 * `@InjectRepository()` follow it too.
 *
 *   @Transactional()
 *   async transfer(from: string, to: string, amount: number) {
 *     await this.accounts.decrement({ id: from }, 'balance', amount); // in the transaction
 *     await this.host.tx.increment(Account, { id: to }, 'balance', amount); // same one
 *   }
 *
 * Work a transaction starts but doesn't await (a timer, a fire-and-forget call) sees no
 * transaction once it has ended.
 */
export class TypeOrmTransactionHost {
  private readonly als = new AsyncLocalStorage<TransactionFrame>();
  // SQLite: one connection, shared in turns (see single-connection.ts).
  private readonly turns: Turns | undefined;

  constructor(
    readonly name: string,
    readonly dataSource: DataSource,
    options: TransactionHostOptions = {},
  ) {
    if (isSingleConnection(dataSource))
      this.turns = turnsFor(dataSource, name, options.acquireTimeout);
  }

  /** The transaction's `EntityManager` in this async context, else `dataSource.manager`. */
  get tx(): EntityManager {
    return this.live()?.manager ?? this.dataSource.manager;
  }

  /** The repository of `entity` on `host.tx`: in the transaction in progress, if any. */
  getRepository<E extends ObjectLiteral>(entity: EntityTarget<E>): Repository<E> {
    return this.tx.getRepository(entity);
  }

  /** Whether a transaction of this data source is in progress in this async context. */
  isTransactionActive(): boolean {
    return this.live() !== undefined;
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

  /**
   * Runs `fn` with no transaction: `host.tx` is `dataSource.manager` in it. On SQLite there
   * is one connection, so inside an open transaction its queries still run in it, and starting
   * a transaction in it throws (it would wait for the open one forever).
   */
  withoutTransaction<R>(fn: () => R): R {
    const frame = this.live();

    if (!frame || !this.turns) return this.als.exit(fn);

    return this.als.run(
      { manager: undefined, hooks: [], done: false, suspended: true, parent: frame },
      fn,
    );
  }

  /**
   * Runs `fn` once the outermost transaction in progress commits (not on rollback, and not
   * when the savepoint it was added in rolls back), or now outside one. Errors from it reject
   * `withTransaction()` after the commit.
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

    if (store && rootEnded(store)) return this.als.exit(() => this.run(options, fn));

    if (store?.suspended) throw this.sqliteNested('a transaction inside withoutTransaction()');

    const current = this.live();
    const propagation = options.propagation ?? 'required';

    if (current && propagation !== 'requiresNew' && options.isolationLevel !== undefined)
      throw new TypeError(
        `TypeOrmTransactionHost(${this.name}): isolationLevel applies only when a transaction` +
          ` starts; this one ${propagation === 'nested' ? 'is a savepoint in' : 'joins'} the one in progress`,
      );

    // The call it runs in: checked before the work starts and before the commit.
    const call = currentCall();

    call?.throwIfAborted();

    if (current && propagation === 'required') return fn();

    if (current && propagation === 'nested') return this.savepoint(current, fn, call);

    if (current && this.turns) throw this.sqliteNested('requiresNew inside a transaction');

    const frame: TransactionFrame = { manager: undefined, hooks: [], done: false };
    const work = (manager: EntityManager) => this.enter(frame, manager, fn, call);
    const level = options.isolationLevel;
    const begin = () =>
      level ? this.dataSource.transaction(level, work) : this.dataSource.transaction(work);
    let result: R;

    try {
      result = await (this.turns ? this.turns.run(begin) : begin());
    } finally {
      frame.done = true;
    }

    // After the commit, whatever the call does now: they run outside it.
    await runOutsideCall(() => runHooks(frame.hooks));

    return result;
  }

  /** `manager.transaction()` on the open transaction's runner: TypeORM makes it a savepoint. */
  private async savepoint<R>(
    parent: TransactionFrame,
    fn: () => R | Promise<R>,
    call: CallScope | undefined,
  ): Promise<R> {
    const frame: TransactionFrame = { manager: undefined, hooks: [], done: false, parent };

    try {
      const result = await parent.manager!.transaction((manager) =>
        this.enter(frame, manager, fn, call),
      );

      parent.hooks.push(...frame.hooks); // released: its callbacks wait for the outer commit

      return result;
    } finally {
      frame.done = true;
    }
  }

  private sqliteNested(what: string): Error {
    return new Error(
      `TypeOrmTransactionHost(${this.name}): ${what} can't run on SQLite: it has one` +
        ' connection, so the new transaction would wait for the open one forever',
    );
  }

  private enter<R>(
    frame: TransactionFrame,
    manager: EntityManager,
    fn: () => R | Promise<R>,
    call: CallScope | undefined,
  ): Promise<R> {
    frame.manager = manager;

    return this.als.run(frame, () => guardTransaction(call, fn));
  }
}

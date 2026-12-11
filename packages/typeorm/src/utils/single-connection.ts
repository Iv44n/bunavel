import type { DataSource, QueryRunner } from 'typeorm';
import { Turns } from './turns';

export { AcquireTimeoutError, Turns } from './turns';

// TypeORM's SQLite-family drivers have one connection and one query runner for the whole data
// source. Two transactions at once would share it (the second becomes a savepoint of the
// first), and a write from elsewhere while one is open would land in it and roll back with it.
const SINGLE = new Set([
  'better-sqlite3',
  'sqljs',
  'capacitor',
  'cordova',
  'expo',
  'nativescript',
  'react-native',
]);

/** Whether the data source runs every query on one connection. */
export function isSingleConnection(dataSource: DataSource): boolean {
  return SINGLE.has(dataSource.options.type);
}

/** How long a SQLite transaction or write waits for its turn by default, in ms. */
export const DEFAULT_ACQUIRE_TIMEOUT = 30_000;

// The manager methods that open a transaction of their own (TypeORM's persistence runs
// `save`, `remove`, `softRemove` and `recover` in one), plus `transaction` itself.
const TRANSACTIONAL = ['save', 'remove', 'softRemove', 'recover', 'transaction'] as const;

type Fn = (...args: unknown[]) => unknown;

/**
 * Routes a query runner through the turns: `query()` waits outside the turn in progress, and
 * a transaction begun on it from outside a turn takes one, held until it commits or rolls back.
 */
function patchRunner(runner: QueryRunner, turns: Turns, patched: WeakSet<QueryRunner>): void {
  if (patched.has(runner)) return;

  patched.add(runner);
  const r = runner as unknown as Record<string, Fn>;
  const query = r.query!.bind(runner);

  r.query = (...args) => turns.gate(() => Promise.resolve(query(...args)));
  const start = r.startTransaction!.bind(runner);

  r.startTransaction = async (...args) => {
    // In its own turn (a host transaction, a save), or nested in a transaction begun on the
    // runner: TypeORM makes it a savepoint, as usual.
    if (turns.holds() || turns.heldManually()) return start(...args);

    // Before TypeORM reads the runner's state, so it never begins inside another's.
    await turns.beginManual();

    try {
      const result = await start(...args);

      turns.markBegun();

      return result;
    } catch (error) {
      turns.endManual(true);
      throw error;
    }
  };

  for (const end of ['commitTransaction', 'rollbackTransaction'] as const) {
    const original = r[end]!.bind(runner);

    r[end] = async (...args) => {
      try {
        return await original(...args);
      } finally {
        if (!runner.isTransactionActive) turns.endManual();
      }
    };
  }
}

const installed = new WeakMap<DataSource, Turns>();

/**
 * The turns of a single-connection data source, installed once: every query runner the driver
 * makes (the shared one, and the one after `destroy()` and `initialize()`) and the data
 * source manager's transactional methods go through them.
 */
export function turnsFor(dataSource: DataSource, label: string, timeout?: number): Turns {
  let turns = installed.get(dataSource);

  if (turns) return turns;

  const t = new Turns(label, timeout ?? DEFAULT_ACQUIRE_TIMEOUT);

  installed.set(dataSource, t);
  const patched = new WeakSet<QueryRunner>();
  const driver = dataSource.driver as unknown as Record<string, Fn>;
  const create = driver.createQueryRunner!.bind(dataSource.driver);

  driver.createQueryRunner = (...args) => {
    const runner = create(...args) as QueryRunner;

    patchRunner(runner, t, patched);

    return runner;
  };

  if (dataSource.isInitialized) dataSource.driver.createQueryRunner('master');

  const manager = dataSource.manager as unknown as Record<string, Fn>;

  for (const method of TRANSACTIONAL) {
    const original = manager[method]!.bind(manager);

    manager[method] = (...args) => t.run(() => original(...args));
  }

  return t;
}

import { describe, expect, test } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { currentOf, followTransaction, rootOf } from '../packages/core/src/internal';

/*
 * followTransaction(), the stand-in @InjectPrisma() and @InjectDrizzle() inject, on a fake
 * client: no database. `current()` reads an AsyncLocalStorage, as the transaction hosts do.
 */

class Delegate {
  constructor(readonly who: string) {}

  /** A lazy query: bound to its delegate when built, run when awaited. */
  query() {
    return Promise.resolve(this.who);
  }
}

class FakeClient {
  readonly name = 'client';
  readonly cat = new Delegate('root');
  readonly $client = { pool: true };

  get [Symbol.toStringTag]() {
    return 'FakeClient';
  }

  describe(this: { cat: Delegate }) {
    return this.cat.who;
  }
}

interface Frame {
  tx: object;
  done: boolean;
}

function setup() {
  const als = new AsyncLocalStorage<Frame>();
  const root = new FakeClient();
  const tx = { cat: new Delegate('tx'), rollback() {}, describe: root.describe };
  const link = {
    current: () => {
      const frame = als.getStore();

      return frame && !frame.done ? frame.tx : undefined;
    },
  };
  const stand = followTransaction(root, link, ['transaction', 'overridden']);

  async function inTx<R>(fn: () => R | Promise<R>): Promise<R> {
    const frame = { tx, done: false };

    try {
      return await als.run(frame, fn);
    } finally {
      frame.done = true; // committed: work left running sees no transaction
    }
  }

  return { als, root, tx, stand, inTx };
}

describe('followTransaction()', () => {
  test('reads resolve on the transaction inside one, on the client outside', async () => {
    const { root, tx, stand, inTx, als } = setup();

    expect(stand.cat.who).toBe('root');
    expect(stand.describe()).toBe('root');
    await inTx(() => {
      expect(stand.cat).toBe(tx.cat);
      expect(stand.describe()).toBe('tx'); // `this` is the stand-in, which reads tx.cat
      expect(stand.$client).toBe(root.$client); // only the client has it
      expect(als.exit(() => stand.cat.who)).toBe('root'); // withoutTransaction()
    });
    expect((stand as unknown as { transaction: string }).transaction).toBe('overridden');
    expect(rootOf(stand)).toBe(root);
    expect(rootOf(root)).toBe(root);
    expect(currentOf(stand)).toBe(root);
    await inTx(() => expect(currentOf(stand)).toBe(tx));
  });

  test('is not a thenable: awaiting it gives it back', async () => {
    const { stand, inTx } = setup();

    expect((stand as unknown as { then?: unknown }).then).toBeUndefined();
    expect(await stand).toBe(stand);
    expect(await Promise.resolve(stand)).toBe(stand);
    await inTx(async () => expect(await stand).toBe(stand));
  });

  test('a delegate or query keeps the client it was read from', async () => {
    const { stand, inTx } = setup();
    const outside = stand.cat;
    let inside!: Delegate;
    let built!: PromiseLike<string>;

    await inTx(() => {
      expect(outside.who).toBe('root'); // read before the transaction: the client's
      inside = stand.cat;
      built = stand.cat.query();
    });
    expect(inside.who).toBe('tx'); // read inside: the transaction's, even after it ended
    expect(await built).toBe('tx'); // a lazy query binds when built, not when awaited
    expect(stand.cat.who).toBe('root');
  });

  test('concurrent work in one transaction, and in none, each see their own', async () => {
    const { stand, inTx } = setup();
    let late!: Promise<string>;

    const [inside, outside] = await Promise.all([
      inTx(async () => {
        const all = await Promise.all([1, 2, 3].map(async () => stand.cat.query()));

        late = new Promise((resolve) => setTimeout(() => resolve(stand.cat.who), 5));

        return all;
      }),
      (async () => {
        await Bun.sleep(1);

        return stand.cat.who;
      })(),
    ]);

    expect(inside).toEqual(['tx', 'tx', 'tx']);
    expect(outside).toBe('root');
    expect(await late).toBe('root'); // a timer left running after the commit
  });

  test('keys, writes, has, typeof, instanceof, JSON and inspect are the client', async () => {
    const { root, stand, inTx } = setup();

    expect(typeof stand).toBe('object');
    expect(stand).toBeInstanceOf(FakeClient);
    expect(Object.prototype.toString.call(stand)).toBe('[object FakeClient]');
    expect(Object.keys(stand)).toEqual(Object.keys(root));
    expect(Reflect.ownKeys(stand)).toEqual(Reflect.ownKeys(root));
    expect(JSON.stringify(stand)).toBe(JSON.stringify(root));
    expect({ ...stand }).toEqual({ ...root });
    expect('cat' in stand && 'transaction' in stand).toBe(true);
    expect('rollback' in stand).toBe(false);
    await inTx(() => expect('rollback' in stand).toBe(true));
    (stand as unknown as { extra: number }).extra = 1;
    expect((root as unknown as { extra: number }).extra).toBe(1);
    delete (stand as unknown as { extra?: number }).extra;
    expect('extra' in root).toBe(false);
    expect(Bun.inspect.custom as symbol).toBe(Symbol.for('nodejs.util.inspect.custom'));
    expect(Bun.inspect(stand)).toContain('FakeClient');
    expect(Bun.inspect(stand)).toContain('"root"');
    await inTx(() => expect(Bun.inspect(stand)).toContain('"tx"'));
  });
});

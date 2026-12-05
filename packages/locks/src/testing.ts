import type { LockStore } from './store';

export interface LockStoreContractOptions {
  /** Add the race cases (concurrent acquirers on one key). Default true. */
  concurrent?: boolean;
  /** Concurrent callers per race. Default 16. */
  callers?: number;
  /**
   * Lease length (ms) in the expiry cases, which wait in real time (about 3 × this per
   * case). Default 200. Raise it for a store reached over a slow network.
   */
  expiryTtl?: number;
}

export interface LockStoreContractCase {
  name: string;
  run: () => Promise<void>;
}

class ContractError extends Error {
  override name = 'LockStoreContractError';
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ContractError(message);
}

const sleep = (ms: number) => Bun.sleep(ms);
const LONG = 60_000;

/**
 * The cases every LockStore must pass, as `{ name, run }` for any test runner:
 *
 *   for (const c of lockStoreContract(() => new PostgresLockStore(sql))) test(c.name, c.run);
 *
 * Each case uses fresh random keys, so one store can serve every case (and runs can share
 * a database). A failed check throws, naming what the store got wrong.
 */
export function lockStoreContract(
  create: () => LockStore | Promise<LockStore>,
  options: LockStoreContractOptions = {},
): LockStoreContractCase[] {
  const callers = options.callers ?? 16;
  const ttl = options.expiryTtl ?? 200;
  if (!Number.isInteger(callers) || callers < 2)
    throw new RangeError(`lockStoreContract: callers must be an integer >= 2, got ${callers}`);
  const run = Bun.randomUUIDv7();
  let n = 0;
  const key = (label: string) => `contract:${run}:${++n}:${label}`;
  const owner = (label: string) => `owner:${run}:${label}`;
  const token = (r: { acquired: boolean; fencingToken?: number }, what: string): number => {
    check(r.acquired, `${what}: expected acquire() to succeed, got ${JSON.stringify(r)}`);
    const t = r.fencingToken;
    check(
      typeof t === 'number' && Number.isSafeInteger(t) && t > 0,
      `${what}: fencing token must be a positive safe integer, got ${String(t)}`,
    );
    return t;
  };

  const cases: LockStoreContractCase[] = [
    {
      name: 'acquires a free key with a positive fencing token',
      async run() {
        const store = await create();
        token(await store.acquire(key('free'), owner('a'), LONG), 'free key');
      },
    },
    {
      name: 'refuses a held key to another owner (and to the same owner again)',
      async run() {
        const store = await create();
        const k = key('held');
        token(await store.acquire(k, owner('a'), LONG), 'first acquire');
        const other = await store.acquire(k, owner('b'), LONG);
        check(!other.acquired, `a held key was granted to another owner: ${JSON.stringify(other)}`);
        const again = await store.acquire(k, owner('a'), LONG);
        check(
          !again.acquired,
          'acquire() is not re-entrant: a held key must be refused to its owner too',
        );
      },
    },
    {
      name: 'release frees the key for the next owner, with a greater token',
      async run() {
        const store = await create();
        const k = key('release');
        const t1 = token(await store.acquire(k, owner('a'), LONG), 'first acquire');
        check(
          (await store.release(k, owner('a'))) === true,
          'release() by the owner must return true',
        );
        const t2 = token(await store.acquire(k, owner('b'), LONG), 'acquire after release');
        check(t2 > t1, `tokens must grow: got ${t1} then ${t2}`);
        check(
          (await store.release(k, owner('a'))) === false,
          'a second release by the old owner must return false',
        );
      },
    },
    {
      name: 'release and renew by another owner are refused and change nothing',
      async run() {
        const store = await create();
        const k = key('foreign');
        token(await store.acquire(k, owner('a'), LONG), 'acquire');
        check(
          (await store.release(k, owner('b'))) === false,
          'release() by a non-owner must return false',
        );
        check(
          (await store.renew(k, owner('b'), LONG)) === false,
          'renew() by a non-owner must return false',
        );
        check(
          !(await store.acquire(k, owner('c'), LONG)).acquired,
          'a non-owner release freed the key',
        );
        check(
          (await store.renew(k, owner('a'), LONG)) === true,
          'renew() by the owner must return true',
        );
      },
    },
    {
      name: 'renew and release of an unknown key return false',
      async run() {
        const store = await create();
        check(
          (await store.renew(key('none'), owner('a'), LONG)) === false,
          'renew() of an unknown key must return false',
        );
        check(
          (await store.release(key('none'), owner('a'))) === false,
          'release() of an unknown key must return false',
        );
      },
    },
    {
      name: 'an expired lease is free: the old owner can no longer renew or release it',
      async run() {
        const store = await create();
        const k = key('expiry');
        const t1 = token(await store.acquire(k, owner('a'), ttl), 'acquire');
        check(
          !(await store.acquire(k, owner('b'), LONG)).acquired,
          'the key was free before its ttl',
        );
        await sleep(ttl * 2);
        check(
          (await store.renew(k, owner('a'), LONG)) === false,
          'renew() succeeded after the lease expired',
        );
        const t2 = token(await store.acquire(k, owner('b'), LONG), 'acquire after expiry');
        check(t2 > t1, `tokens must grow across expiry: got ${t1} then ${t2}`);
        check(
          (await store.release(k, owner('a'))) === false,
          "the expired owner released the new owner's lease",
        );
        check(
          !(await store.acquire(k, owner('c'), LONG)).acquired,
          'the new lease was freed by the old owner',
        );
      },
    },
    {
      name: 'renew keeps a lease past its original ttl',
      async run() {
        const store = await create();
        const k = key('renew');
        token(await store.acquire(k, owner('a'), ttl), 'acquire');
        for (let i = 0; i < 4; i++) {
          await sleep(ttl / 2);
          check((await store.renew(k, owner('a'), ttl)) === true, `renewal ${i + 1} was refused`);
        }
        check(!(await store.acquire(k, owner('b'), LONG)).acquired, 'a renewed lease was taken');
      },
    },
    {
      name: 'fencing tokens strictly increase across keys and owners',
      async run() {
        const store = await create();
        let last = 0;
        for (let i = 0; i < 10; i++) {
          const k = key(`seq-${i % 3}`);
          const t = token(await store.acquire(k, owner(`o${i}`), LONG), `acquire ${i}`);
          check(t > last, `token ${t} after ${last}`);
          last = t;
          await store.release(k, owner(`o${i}`));
        }
      },
    },
    {
      name: 'accepts a ttl past 32 bits',
      async run() {
        const store = await create();
        const k = key('long-ttl');
        token(await store.acquire(k, owner('a'), 2 ** 33), 'acquire with ttl 2^33 ms');
        check((await store.renew(k, owner('a'), 2 ** 33)) === true, 'renew with ttl 2^33 ms');
        check(!(await store.acquire(k, owner('b'), LONG)).acquired, 'a long lease was free');
      },
    },
    {
      name: 'keeps unusual keys distinct',
      async run() {
        const store = await create();
        const base = key('odd');
        const variants = [
          '',
          ' ',
          'A',
          'a',
          'a ',
          'ü',
          '😀',
          "'",
          '"',
          '%',
          '_',
          '\\',
          ':x',
          '{x}',
          '*',
          'a\nb',
        ];
        for (const v of variants)
          token(
            await store.acquire(base + v, owner(`v${v}`), LONG),
            `key ${JSON.stringify(base + v)}`,
          );
      },
    },
  ];

  if (options.concurrent !== false) {
    cases.push(
      {
        name: `${callers} concurrent acquirers on a free key: exactly one wins`,
        async run() {
          const store = await create();
          const k = key('race');
          const results = await Promise.all(
            Array.from({ length: callers }, (_, i) => store.acquire(k, owner(`r${i}`), LONG)),
          );
          const winners = results.filter((r) => r.acquired);
          check(winners.length === 1, `${winners.length} of ${callers} concurrent acquirers won`);
        },
      },
      {
        name: `${callers} concurrent acquirers on an expired key: exactly one wins, with a greater token`,
        async run() {
          const store = await create();
          const k = key('race-expired');
          const t1 = token(await store.acquire(k, owner('first'), ttl), 'first acquire');
          await sleep(ttl * 2);
          const results = await Promise.all(
            Array.from({ length: callers }, (_, i) => store.acquire(k, owner(`r${i}`), LONG)),
          );
          const winners = results.filter((r) => r.acquired);
          check(
            winners.length === 1,
            `${winners.length} of ${callers} concurrent acquirers won an expired key`,
          );
          check(
            token(winners[0]!, 'winner') > t1,
            'the winner of an expired key must get a greater token',
          );
        },
      },
      {
        name: `${callers} concurrent acquirers on distinct keys: all win with distinct tokens`,
        async run() {
          const store = await create();
          const results = await Promise.all(
            Array.from({ length: callers }, (_, i) =>
              store.acquire(key(`many-${i}`), owner(`m${i}`), LONG),
            ),
          );
          const tokens = results.map((r, i) => token(r, `distinct key ${i}`));
          check(new Set(tokens).size === tokens.length, `duplicate tokens: ${tokens.join(', ')}`);
        },
      },
      {
        name: 'concurrent release and acquire: never two holders',
        async run() {
          const store = await create();
          const k = key('handover');
          token(await store.acquire(k, owner('a'), LONG), 'acquire');
          const [released, ...results] = await Promise.all([
            store.release(k, owner('a')),
            ...Array.from({ length: callers }, (_, i) => store.acquire(k, owner(`h${i}`), LONG)),
          ]);
          check(released === true, 'release() by the owner must return true');
          const winners = results.filter((r) => (r as { acquired: boolean }).acquired);
          check(winners.length <= 1, `${winners.length} acquirers won one key`);
        },
      },
    );
  }
  return cases;
}

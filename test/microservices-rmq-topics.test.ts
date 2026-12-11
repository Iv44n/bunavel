import { describe, expect, test } from 'bun:test';
import { RmqTopicIndex } from '../packages/microservices/src/transports/rmq/rmq-wildcards';

const matchRmqPattern = (pattern: string, key: string): boolean =>
  new RmqTopicIndex([pattern]).match(key) !== undefined;

/** A seeded generator (mulberry32), so a failing fuzz case can be replayed. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);

    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The topic rules written as directly as possible, to check the trie against. */
function reference(pattern: string, key: string): boolean {
  if (key.length > 255) return false;

  const p = pattern ? pattern.split('.') : [];
  const k = key ? key.split('.') : [];

  const go = (i: number, j: number): boolean => {
    if (i === p.length) return j === k.length;

    if (p[i] === '#') {
      for (let take = j; take <= k.length; take++) if (go(i + 1, take)) return true;

      return false;
    }

    return j < k.length && (p[i] === '*' || p[i] === k[j]) && go(i + 1, j + 1);
  };

  return go(0, 0);
}

describe('RMQ topic patterns', () => {
  const cases: Array<[string, string, boolean]> = [
    ['orders.*', 'orders.created', true],
    ['orders.*', 'orders', false],
    ['orders.*', 'orders.created.eu', false],
    ['orders.#', 'orders', true],
    ['orders.#', 'orders.created.eu', true],
    ['#', '', true],
    ['#.#', '', true],
    ['*', '', false],
    ['', '', true],
    ['', 'a', false],
    ['*', 'a', true],
    ['a.*.c', 'a..c', true], // an empty word is still a word
    ['a.#.c', 'a.c', true],
    ['a.#.c', 'a.b.b.c', true],
    ['a.#.c', 'a.b.b', false],
    ['#.c', 'c', true],
    ['*.#.*', 'a', false],
    ['*.#.*', 'a.b', true],
    ['a#', 'ab', false], // wildcards only count as whole words
    ['a#', 'a#', true],
    ['a.*', 'a.*', true],
    ['#', 'x'.repeat(256), false], // over 255 UTF-16 units
    ['#', 'x'.repeat(255), true],
  ];

  test.each(cases)('%p against %p is %p', (pattern, key, expected) => {
    expect(matchRmqPattern(pattern, key)).toBe(expected);
    expect(reference(pattern, key)).toBe(expected);
  });

  test('agrees with the rules on random patterns and keys', () => {
    const seed = 20261207;
    const random = seeded(seed);
    // Keys may hold `*` and `#` as plain words; `a#` and `*a` are literals in patterns too.
    const words = ['a', 'b', '', 'ab', 'A', 'a#', '*a', '*', '#'];
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
    const join = (n: number, from: readonly string[]) =>
      Array.from({ length: n }, () => pick(from)).join('.');

    for (let round = 0; round < 3000; round++) {
      const patterns = Array.from({ length: 1 + Math.floor(random() * 5) }, () =>
        join(Math.floor(random() * 6), words),
      );
      const index = new RmqTopicIndex(patterns);

      for (let k = 0; k < 10; k++) {
        const key = join(Math.floor(random() * 9), words);
        const expected = patterns.find((p) => reference(p, key));

        expect({ seed, patterns, key, got: index.match(key) }).toEqual({
          seed,
          patterns,
          key,
          got: expected,
        });
      }
    }
  });

  test('the earliest added pattern wins when several match', () => {
    const index = new RmqTopicIndex(['a.#', 'a.*', '#', 'a.*']);

    expect(index.match('a.b')).toBe('a.#');
    expect(new RmqTopicIndex(['#.b', 'a.*']).match('a.b')).toBe('#.b');
    expect(new RmqTopicIndex(['a.*', '#.b']).match('a.b')).toBe('a.*');
    expect(index.match('z')).toBe('#');
    expect(index.size).toBe(4);
    expect(new RmqTopicIndex().match('a')).toBeUndefined();
  });

  test('stacked wildcards cannot make a hostile key slow', () => {
    // Backtracking on these would take on the order of 2^127 steps; the walk stays linear.
    const stacked = Array.from({ length: 60 }, () => '#.*').join('.') + '.never';
    const many = Array.from({ length: 250 }, (_, i) => '*.'.repeat(i) + '#.*.#.never');
    const index = new RmqTopicIndex([stacked, ...many]);
    const keys = [Array.from({ length: 127 }, () => 'a').join('.'), '.'.repeat(255)];

    index.match(keys[0]!); // warm up
    const started = performance.now();

    for (const key of keys) expect(index.match(key)).toBeUndefined();

    expect(performance.now() - started).toBeLessThan(50);
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import type { TestingModule } from 'bunavel/testing';
import { PG_URL, bootApp, gql } from './support';

const SIGN_IN = 'signIn(input: { email: "nobody@example.com", password: "guess" }) { token }';

describe.skipIf(!PG_URL)('limits (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: (() => Promise<void>) | undefined;

  // A fresh app per test, so each starts with empty rate-limit counters.
  async function boot(limit: number) {
    ({ app, close } = await bootApp('limits', { AUTH_RATE_LIMIT: String(limit) }));
  }

  afterEach(() => close?.());

  test('signIn is rate-limited per client: TOO_MANY_REQUESTS past the limit', async () => {
    await boot(3);

    for (let i = 0; i < 3; i++) {
      const res = await gql(app, `mutation { ${SIGN_IN} }`);

      expect(res.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
    }

    const blocked = await gql(app, `mutation { ${SIGN_IN} }`);

    expect(blocked.errors?.[0]).toMatchObject({
      message: 'Too Many Requests',
      extensions: { code: 'TOO_MANY_REQUESTS', status: 429 },
    });
  });

  test('aliased fields in one request each count against the limit', async () => {
    await boot(3);

    const signUp = (n: number) =>
      `u${n}: signUp(input: { email: "user${n}@example.com", name: "u", password: "correct horse" }) { token }`;
    const res = await gql(app, `mutation { ${[1, 2, 3, 4].map(signUp).join(' ')} }`);

    // Three accounts were made; the fourth field was refused.
    expect(res.errors).toHaveLength(1);
    expect(res.errors?.[0]).toMatchObject({
      path: ['u4'],
      extensions: { code: 'TOO_MANY_REQUESTS' },
    });
  });

  test('too many aliased signIn fields are refused before anything runs', async () => {
    await boot(1000);

    const aliases = Array.from({ length: 6 }, (_, i) => `a${i}: ${SIGN_IN}`).join(' ');
    const res = await gql(app, `mutation { ${aliases} }`);

    expect(res.data).toBeUndefined();
    expect(res.errors?.[0]?.extensions?.code).toBe('QUERY_TOO_COMPLEX');
  });

  test('an expensive query is refused by maxComplexity', async () => {
    await boot(1000);

    const page =
      'feed(first: 50) { edges { node { title comments(first: 50) { body author { name } } } } }';
    const aliases = Array.from({ length: 10 }, (_, i) => `p${i}: ${page}`).join(' ');

    expect((await gql(app, `{ ${page} }`)).errors).toBeUndefined();
    expect((await gql(app, `{ ${aliases} }`)).errors?.[0]?.extensions?.code).toBe(
      'QUERY_TOO_COMPLEX',
    );
  });
});

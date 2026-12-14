import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatsService } from '../src/cats/cats.service';
import { OwnersService } from '../src/owners/owners.service';

type GqlResult = {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
};

let app: Application;

const gql = (query: string, variables?: Record<string, unknown>) =>
  request(app).post('/graphql').send({ query, variables }).expect(200).json<GqlResult>();

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  await app.init();
});

afterAll(() => app.close());

describe('queries', () => {
  test('lists cats with a getter field', async () => {
    const res = await gql('{ cats { id name humanAge } }');

    expect(res.data?.cats).toEqual([
      { id: '1', name: 'Tom', humanAge: 21 },
      { id: '2', name: 'Felix', humanAge: 35 },
      { id: '3', name: 'Mittens', humanAge: 7 },
    ]);
  });

  test('takes an argument and answers null for a missing cat', async () => {
    expect((await gql('{ cat(id: "2") { name nickname } }')).data).toEqual({
      cat: { name: 'Felix', nickname: 'Fe' },
    });
    expect((await gql('{ cat(id: "99") { name } }')).data).toEqual({ cat: null });
  });

  test('the owner field resolver loads every owner of a level in one batch', async () => {
    const owners = app.get(OwnersService);

    owners.batches.length = 0;
    const res = await gql('{ cats { name owner { name } } }');

    expect(res.data?.cats).toEqual([
      { name: 'Tom', owner: { name: 'Ada' } },
      { name: 'Felix', owner: { name: 'Grace' } },
      { name: 'Mittens', owner: { name: 'Ada' } },
    ]);
    // Three cats, two distinct owners, one call.
    expect(owners.batches).toEqual([['1', '2']]);
  });
});

describe('mutations', () => {
  test('createCat validates and trims its input with the zod schema', async () => {
    const res = await gql(
      'mutation ($input: CreateCatInput!) { createCat(input: $input) { id name owner { name } } }',
      { input: { name: '  Luna ', age: 2, ownerId: '2' } },
    );

    expect(res.data?.createCat).toEqual({ id: '4', name: 'Luna', owner: { name: 'Grace' } });
  });

  test('a value that fails the schema is a BAD_USER_INPUT error', async () => {
    const res = await gql(
      'mutation { createCat(input: { name: "X", age: 1, ownerId: "1" }) { id } }',
    );

    expect(res.data).toBeNull();
    expect(res.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  });

  test('an HttpException maps to an error code', async () => {
    const res = await gql('mutation { removeCat(id: "99") }');

    expect(res.errors?.[0]).toMatchObject({
      message: 'Cat 99 not found',
      extensions: { code: 'NOT_FOUND' },
    });
  });

  test('mutations over GET are refused', async () => {
    await request(app)
      .get(`/graphql?query=${encodeURIComponent('mutation { removeCat(id: "1") }')}`)
      .expect(405)
      .expect('allow', 'POST');
  });
});

describe('subscriptions', () => {
  test('catAdded streams new cats over Server-Sent Events, filtered by owner', async () => {
    // Aborting the request is how a client disconnects when there is no socket.
    const client = new AbortController();
    const res = await app.handle('/graphql', {
      signal: client.signal,
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { catAdded(ownerId: "1") { name } }' }),
    });

    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    // Reading starts the stream; the subscription is live once the source has a subscriber.
    const first = reader.read();
    const cats = app.get(CatsService);

    while (cats.pubSub.subscriberCount('catAdded') === 0) await Bun.sleep(1);

    // Owner 2's cat is filtered out; owner 1's reaches the subscriber.
    await gql('mutation { createCat(input: { name: "Shadow", age: 4, ownerId: "2" }) { id } }');
    await gql('mutation { createCat(input: { name: "Smokey", age: 6, ownerId: "1" }) { id } }');
    let text = decoder.decode((await first).value);

    while (!text.includes('event: next')) text += decoder.decode((await reader.read()).value);

    expect(text).toContain('event: next\ndata: {"data":{"catAdded":{"name":"Smokey"}}}');
    expect(text).not.toContain('Shadow');
    // Disconnecting ends the subscription: its PubSub subscriber goes away.
    client.abort();
    await reader.cancel();

    while (cats.pubSub.subscriberCount('catAdded') > 0) await Bun.sleep(1);
  });
});

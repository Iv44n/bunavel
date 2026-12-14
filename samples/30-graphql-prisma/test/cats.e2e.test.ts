import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { createTables, dropTables, seed } from '../src/database/tables';

/*
 * Needs Postgres: TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
 * and the client generated once with `bun run prisma:generate`.
 */
const PG_URL = process.env.TEST_PG_URL;
const SCHEMA = 'sample_30_graphql_prisma';

type GqlResult = {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
};

describe.skipIf(!PG_URL)('GraphQL over Prisma (TEST_PG_URL)', () => {
  let app: Application;
  let admin: SQL;

  const gql = (query: string) =>
    request(app).post('/graphql').send({ query }).expect(200).json<GqlResult>();

  beforeAll(async () => {
    admin = new SQL(PG_URL!);
    await createTables(admin, SCHEMA);
    process.env.DATABASE_URL = PG_URL;
    process.env.DATABASE_SCHEMA = SCHEMA;
    // Imported here, after the env is set and only when Postgres is there to run against.
    const { AppModule } = await import('../src/app.module');

    app = await Bunavel.create(AppModule);
    await app.init();
  });

  beforeEach(() => seed(admin, SCHEMA));

  afterAll(async () => {
    await app?.close();
    await dropTables(admin, SCHEMA);
    await admin.close();
  });

  test('cats with their owners, and owners with their cats', async () => {
    const res = await gql(
      '{ cats { name owner { name } } owners { name catCount cats { name } } }',
    );

    expect(res.data).toEqual({
      cats: [
        { name: 'Tom', owner: { name: 'Ada' } },
        { name: 'Felix', owner: { name: 'Grace' } },
        { name: 'Mittens', owner: { name: 'Ada' } },
      ],
      owners: [
        { name: 'Ada', catCount: 2, cats: [{ name: 'Tom' }, { name: 'Mittens' }] },
        { name: 'Grace', catCount: 1, cats: [{ name: 'Felix' }] },
      ],
    });
  });

  test('createCat validates, then inserts through Prisma', async () => {
    const res = await gql('mutation { createCat(input: { name: " Luna ", age: 2 }) { id name } }');

    expect(res.data?.createCat).toEqual({ id: 4, name: 'Luna' });
    expect((await gql('{ cat(id: 4) { name owner { name } } }')).data).toEqual({
      cat: { name: 'Luna', owner: null },
    });

    const bad = await gql('mutation { createCat(input: { name: "L", age: 2 }) { id } }');

    expect(bad.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  });

  test('adoptCat moves a cat and both counts in one transaction', async () => {
    const res = await gql('mutation { adoptCat(catId: 1, ownerId: 2) { name owner { name } } }');

    expect(res.data?.adoptCat).toEqual({ name: 'Tom', owner: { name: 'Grace' } });
    expect((await gql('{ owners { name catCount } }')).data?.owners).toEqual([
      { name: 'Ada', catCount: 1 },
      { name: 'Grace', catCount: 2 },
    ]);
  });

  test('a failed adoption rolls every step back', async () => {
    // Owner 9 doesn't exist: the foreign key fails, after the cat moved, and nothing is kept.
    const res = await gql('mutation { adoptCat(catId: 1, ownerId: 9) { name } }');

    expect(res.errors?.[0]?.extensions?.code).toBe('UNPROCESSABLE_ENTITY');
    expect((await gql('{ cat(id: 1) { owner { name } } }')).data).toEqual({
      cat: { owner: { name: 'Ada' } },
    });
    expect((await gql('{ owners { name catCount } }')).data?.owners).toEqual([
      { name: 'Ada', catCount: 2 },
      { name: 'Grace', catCount: 1 },
    ]);
  });

  test('a unique violation answers CONFLICT', async () => {
    const res = await gql('mutation { createOwner(name: "Ada") { id } }');

    expect(res.errors?.[0]?.extensions?.code).toBe('CONFLICT');
  });
});

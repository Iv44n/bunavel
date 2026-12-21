import { afterAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { SqlWebhookStore, WebhookSchemaError } from 'bunavel/webhooks';

/*
 * How the SQL webhook store treats errors while it reads its schema version and runs its DDL.
 * Errors are injected through a wrapped client, so every dialect runs the same cases. SQLite
 * runs in-process; the servers run when their URL is set:
 *   TEST_PG_URL=postgres://postgres:pw@127.0.0.1:5432/test
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test
 */
const TARGETS = [
  ['SQLite', 'sqlite', ':memory:'],
  ['Postgres', 'postgres', process.env.TEST_PG_URL],
  ['MySQL', 'mysql', process.env.TEST_MYSQL_URL],
] as const;

for (const [label, , url] of TARGETS.slice(1))
  if (process.env.TEST_REQUIRE_SERVICES && !url)
    throw new Error(`the ${label} URL is required when TEST_REQUIRE_SERVICES is set`);

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-8);
let seq = 0;
const cleanups: Array<() => Promise<unknown>> = [];

afterAll(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const TABLES = ['attempts', 'deliveries', 'messages', 'endpoints', 'migrations'];

/** A database error as Bun's clients report one. */
function dbError(message: string, errno: string | number, code: string): Error {
  return Object.assign(new Error(message), { errno, code });
}

const PERMISSION = () =>
  dbError('permission denied for table migrations', '42501', 'ERR_POSTGRES_SERVER_ERROR');
const CONNECTION_LOST = () =>
  dbError('Connection closed', 'ECONNRESET', 'ERR_POSTGRES_CONNECTION_CLOSED');

interface Faults {
  /** Fails the version read (`select max(version)` / `select version`) with this error. */
  readVersion?: () => Error;
  /** Fails DDL (`create ...`) with the error this returns, or runs it when it returns nothing. */
  ddl?: (attempt: number) => Error | undefined;
}

/** `sql`, with the faults injected; `ddl()` counts the DDL statements tried. */
function faulty(sql: SQL, faults: Faults): { sql: SQL; ddl: () => number } {
  let ddl = 0;

  const unsafe = (text: string, ...rest: unknown[]) => {
    if (/^\s*create /i.test(text)) {
      const error = faults.ddl?.(++ddl);

      if (error) return Promise.reject(error);
    }

    return sql.unsafe(text, ...(rest as [unknown[]]));
  };

  const wrapped = new Proxy(sql, {
    apply(target, thisArg, args: unknown[]) {
      const [first] = args;

      if (faults.readVersion && Array.isArray(first)) {
        const text = first.join('?');

        if (/select (max\(version\)|version) /i.test(text))
          return Promise.reject(faults.readVersion());
      }

      return Reflect.apply(target, thisArg, args);
    },
    get(target, key) {
      if (key === 'unsafe') return unsafe;

      const value: unknown = Reflect.get(target, key, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  return { sql: wrapped, ddl: () => ddl };
}

for (const [label, dialect, url] of TARGETS)
  describe.skipIf(!url)(`webhook store schema errors on ${label}`, () => {
    const shared = url === ':memory:' ? new SQL(':memory:') : undefined;

    const client = (): SQL => {
      if (shared) return shared;

      const sql = new SQL({ url: url!, max: 4 });

      cleanups.push(() => sql.close());

      return sql;
    };

    const prefix = (): string => {
      const p = `whe${run}_${++seq}_`;

      cleanups.push(async () => {
        const admin = shared ?? new SQL({ url: url!, max: 1 });
        const q = dialect === 'mysql' ? '`' : '"';

        for (const t of TABLES) await admin.unsafe(`drop table if exists ${q}${p}${t}${q}`);

        if (!shared) await admin.close();
      });

      return p;
    };

    test('a missing versions table reads as version 0, and init creates the schema', async () => {
      const store = new SqlWebhookStore(client(), { prefix: prefix(), migrate: true });

      expect(await store.version()).toBe(0);
      await store.init();
      expect(await store.version()).toBe(1);
    }, 30_000);

    for (const [what, error, errno] of [
      ['no permission', PERMISSION, '42501'],
      ['a lost connection', CONNECTION_LOST, 'ECONNRESET'],
    ] as const)
      test(`${what} while reading the version fails init, and no DDL runs`, async () => {
        const f = faulty(client(), { readVersion: error });
        const store = new SqlWebhookStore(f.sql, { prefix: prefix(), migrate: true });
        const failure = await store.init().then(
          () => undefined,
          (e: unknown) => e,
        );

        expect(failure).toBeInstanceOf(WebhookSchemaError);
        expect((failure as Error).message).toContain('reading the schema version failed');
        expect((failure as Error).message).toContain(error().message);
        expect((failure as Error).cause).toMatchObject({ errno });
        expect(f.ddl()).toBe(0);
        await expect(store.version()).rejects.toBeInstanceOf(WebhookSchemaError);
      }, 30_000);

    test('a DDL statement that lost a creation race is retried', async () => {
      const race = () => dbError('relation already exists', '42P07', 'ERR_POSTGRES_SERVER_ERROR');
      const f = faulty(client(), { ddl: (n) => (n <= 2 ? race() : undefined) });
      const store = new SqlWebhookStore(f.sql, { prefix: prefix(), migrate: true });

      await store.init();
      expect(await store.version()).toBe(1);
      // The first statement failed twice, then it and the rest ran once each.
      expect(f.ddl()).toBeGreaterThan(2);
    }, 30_000);

    test('any other DDL error fails init at once, wrapped', async () => {
      const f = faulty(client(), { ddl: () => PERMISSION() });
      const store = new SqlWebhookStore(f.sql, { prefix: prefix(), migrate: true });
      const failure = await store.init().then(
        () => undefined,
        (e: unknown) => e,
      );

      expect(failure).toBeInstanceOf(WebhookSchemaError);
      expect((failure as Error).cause).toMatchObject({ errno: '42501' });
      expect(f.ddl()).toBe(1);
    }, 30_000);

    if (dialect === 'postgres')
      test('a real permission error reading the version fails init', async () => {
        const admin = client();
        const p = prefix();
        const role = `whe_role_${run}_${++seq}`;

        await admin.unsafe(
          `create table "${p}migrations" (version int not null primary key, applied_at bigint not null)`,
        );
        await admin.unsafe(`create role ${role} login password 'pw'`);
        cleanups.push(() => admin.unsafe(`drop role if exists ${role}`));

        const target = new URL(url!);

        target.username = role;
        target.password = 'pw';
        const limited = new SQL({ url: target.toString(), max: 1 });

        cleanups.push(() => limited.close());
        const store = new SqlWebhookStore(limited, { prefix: p, migrate: true });
        const failure = await store.init().then(
          () => undefined,
          (e: unknown) => e,
        );

        expect(failure).toBeInstanceOf(WebhookSchemaError);
        expect((failure as Error).message).toContain('reading the schema version failed');
        expect((failure as Error).cause).toMatchObject({ errno: '42501' });
      }, 30_000);
  });

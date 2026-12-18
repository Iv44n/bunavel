// db.query.text sanitizing and db.query.summary, and which observers watch database calls.
import { describe, expect, test } from 'bun:test';
import { Instrumentation, observeLeaf } from '../packages/core/src/internal';
import { sanitizeSql, summarizeSql } from 'bunavel/telemetry';

describe('sanitizeSql()', () => {
  test('replaces string and number literals, keeps names, keywords and placeholders', () => {
    expect(
      sanitizeSql(`select "id", t1.x from users where email = 'a@b.c' and age > 42`, 'postgresql'),
    ).toBe(`select "id", t1.x from users where email = ? and age > ?`);
    expect(
      sanitizeSql(
        'select * from t where a = $1 and b = ? and c = :name and d = 1.5e3',
        'postgresql',
      ),
    ).toBe('select * from t where a = $1 and b = ? and c = :name and d = ?');
    expect(
      sanitizeSql("select 'it''s', E'a\\'b', $$body$$, $tag$x$tag$, 0xff, -7", 'postgresql'),
    ).toBe('select ?, ?, ?, ?, ?, -?');
    expect(sanitizeSql('select x::int, true, null from t')).toBe(
      'select x::int, true, null from t',
    );
  });

  test('drops comments; nothing in a literal leaks past it', () => {
    expect(sanitizeSql("select 1 -- 'secret'\nfrom t /* secret */ where a = 'x'")).toBe(
      'select ? \nfrom t  where a = ?',
    );
    // An unterminated literal runs to the end.
    expect(sanitizeSql("select 'secret")).toBe('select ?');
  });

  test('MySQL: double quotes are strings; an escaped quote redacts the rest', () => {
    expect(
      sanitizeSql(`select * from t where a = "secret" and b = 'x\\\\y' and \`c\` = 1`, 'mysql'),
    ).toBe('select * from t where a = ? and b = ? and `c` = ?');
    // `\'` is an escape by default but not under NO_BACKSLASH_ESCAPES: rather than guess (and
    // keep literals read inside out), everything from that string on is redacted.
    expect(
      sanitizeSql(`select * from t where a like 'x%' escape '\\' and b = 'secret'`, 'mysql'),
    ).toBe('select * from t where a like ? escape ?');
    expect(sanitizeSql(`select 'it\\'s secret', 'x'`, 'mysql')).toBe('select ?');
    // Elsewhere a backslash is an ordinary character in a standard string.
    expect(sanitizeSql(`select 'C:\\' , 'x'`, 'postgresql')).toBe('select ? , ?');
  });

  test('nested block comments (Postgres, SQL Server) end where they end', () => {
    const text =
      "/* disabled: /* old filter */ don't use */ select 'jane@example.com'::text from t";

    expect(sanitizeSql(text, 'postgresql')).toBe(' select ?::text from t');
    expect(summarizeSql(text, 'postgresql')).toBe('SELECT t');
    expect(sanitizeSql(text, 'microsoft.sql_server')).toBe(' select ?::text from t');
    // MySQL doesn't nest: its comment ends at the first */.
    expect(sanitizeSql("/* a /* b */ select 'x'", 'mysql')).toBe(' select ?');
  });

  test('numbers with separators and base prefixes are one literal', () => {
    expect(sanitizeSql('select 1_000_000, 0b0101, 0o17, 0xFF_FF, 1.5e-3', 'postgresql')).toBe(
      'select ?, ?, ?, ?, ?',
    );
  });

  test('an unknown system (or none) takes double quotes as strings, the safe side', () => {
    expect(sanitizeSql(`select * from t where name = "bob"`, 'gcp.spanner')).toBe(
      'select * from t where name = ?',
    );
    expect(sanitizeSql(`select * from t where name = "bob"`)).toBe(
      'select * from t where name = ?',
    );
    expect(summarizeSql(`select * from "users"`, 'gcp.spanner')).toBe('SELECT users');

    // A backslash before a quote is ambiguous there too: the rest is redacted, never kept.
    for (const system of ['gcp.spanner', undefined])
      expect(sanitizeSql(`select 1 where a = 'it\\'s' AND b = 'secret-token'`, system)).toBe(
        'select ? where a = ?',
      );
  });

  test('brackets: ordinary characters on Postgres, names on SQL Server and SQLite', () => {
    // Postgres: an array literal's strings are redacted; a `]` in a string doesn't desync.
    expect(sanitizeSql(`select ARRAY['secret@example.com', 'x]y'] && tags`, 'postgresql')).toBe(
      'select ARRAY[?, ?] && tags',
    );
    expect(sanitizeSql(`select a[1] from t where b = ']' and c = 'secret'`, 'postgresql')).toBe(
      'select a[?] from t where b = ? and c = ?',
    );
    expect(
      sanitizeSql(`select [user id] from [orders] where n = 'secret'`, 'microsoft.sql_server'),
    ).toBe('select [user id] from [orders] where n = ?');
    expect(sanitizeSql(`select [a b] from t`, 'sqlite')).toBe('select [a b] from t');
  });

  test("Oracle: q'[...]' strings are literals, whatever the delimiter", () => {
    expect(sanitizeSql(`select q'[it's secret]', Q'{x}', nq'!y!' from dual`, 'oracle.db')).toBe(
      'select ?, ?, ? from dual',
    );
    expect(sanitizeSql(`select q from t where q = 'x'`, 'oracle.db')).toBe(
      'select q from t where q = ?',
    );
  });

  test('SQLite: a double-quoted word may be a string, so it is redacted', () => {
    expect(sanitizeSql(`select * from "users" where name = "bob"`, 'sqlite')).toBe(
      'select * from ? where name = ?',
    );
    // A summary still reads the quoted target as a name.
    expect(summarizeSql(`select * from "users" where name = "bob"`, 'sqlite')).toBe('SELECT users');
    expect(summarizeSql('insert into `logs` values (1)', 'sqlite')).toBe('INSERT logs');
  });

  test('is linear in the length of the text', () => {
    const long = `select ${"'a', ".repeat(50_000)}1`;
    const started = performance.now();

    expect(sanitizeSql(long).length).toBeLessThan(long.length);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('summarizeSql()', () => {
  test('the first operation and its first target', () => {
    expect(summarizeSql('select a from "public"."users" u join b on true', 'postgresql')).toBe(
      'SELECT public.users',
    );
    expect(summarizeSql('  -- why\n insert into orders (id) values ($1)')).toBe('INSERT orders');
    expect(summarizeSql('UPDATE ONLY accounts SET x = 1')).toBe('UPDATE accounts');
    expect(summarizeSql('delete from `logs` where id = ?', 'mysql')).toBe('DELETE logs');
    expect(summarizeSql('select (select max(id) from a) from b')).toBe('SELECT b');
    expect(summarizeSql('truncate table jobs')).toBe('TRUNCATE jobs');
    expect(summarizeSql('update or ignore users set a = 1', 'sqlite')).toBe('UPDATE users');
    expect(summarizeSql('insert or replace into logs values (1)', 'sqlite')).toBe('INSERT logs');
  });

  test('just the operation when no target is found', () => {
    expect(summarizeSql('select 1')).toBe('SELECT');
    expect(summarizeSql('select * from (select 1) x')).toBe('SELECT');
    expect(summarizeSql('BEGIN')).toBe('BEGIN');
    expect(summarizeSql('with x as (select 1) select * from x')).toBe('WITH');
    expect(summarizeSql('  ')).toBeUndefined();
    expect(summarizeSql('(select 1)')).toBeUndefined();
  });
});

describe('Instrumentation.wants() and accepts()', () => {
  test('observers see only the calls of the ops they list', () => {
    const i = new Instrumentation();
    const seen: string[] = [];

    i.observe({ ops: new Set(['http']), start: (call) => seen.push(`http:${call.op}`) });
    i.observe({ start: (call) => seen.push(`all:${call.op}`) });
    i.begin({ kind: 'client', op: 'db', name: 'q' })!.end();
    expect(seen).toEqual(['all:db']);
  });

  test('false without observers or when every observer names other ops', () => {
    const i = new Instrumentation();

    expect(i.wants('db')).toBe(false);
    const undo = i.observe({ ops: new Set(['http']) });

    expect(i.wants('db')).toBe(false);
    expect(i.wants('http')).toBe(true);
    const undoAll = i.observe({});

    expect(i.wants('db')).toBe(true);
    undoAll();
    expect(i.wants('db')).toBe(false);
    undo();
    expect(i.wants('http')).toBe(false);
  });

  test('observeLeaf() skips start() unless an observer watches the op', async () => {
    const i = new Instrumentation();
    const ended: unknown[] = [];

    i.observe({ ops: new Set(['http']), end: (call) => ended.push(call.op) });
    let built = 0;
    const start = () => (built++, { kind: 'client' as const, op: 'redis' as const, name: 'GET' });

    expect(await observeLeaf(i, 'redis', start, async () => 1)).toBe(1);
    expect(built).toBe(0);
    // An observer that watches redis but declines this call: still not built.
    const undo = i.observe({ ops: new Set(['redis']), accepts: () => false });

    await observeLeaf(i, 'redis', start, async () => 1);
    expect(built).toBe(0);
    undo();
    i.observe({ ops: new Set(['redis']), end: (call) => ended.push(call.name) });
    await expect(
      observeLeaf(i, 'redis', start, () => Promise.reject(new Error('x'))),
    ).rejects.toThrow('x');
    expect(built).toBe(1);
    // The first observer watches http only: it never sees the call.
    expect(ended).toEqual(['GET']);
  });
});

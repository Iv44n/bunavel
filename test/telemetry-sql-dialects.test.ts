// db.query.text per dialect: an unknown system fails closed, and the dialect-specific literals
// and placeholders (E'', SQL Server's money, numbered placeholders).
import { describe, expect, test } from 'bun:test';
import { sanitizeSql, summarizeSql } from 'bunavel/telemetry';

describe('sanitizeSql(): an unknown system fails closed', () => {
  const unknown = ['gcp.spanner', undefined];

  test('the rest of the text from the first construct it cannot classify is redacted', () => {
    for (const system of unknown) {
      // An Oracle-style q-quote would otherwise leak `s secret]` as text.
      expect(
        sanitizeSql(`select a from t where b = 1 and c = q'[it's secret]' and d`, system),
      ).toBe('select a from t where b = ? and c = ?');
      // `#`, `[`, `{`, a backslash, a bare `$`: each reads differently per system.
      expect(sanitizeSql(`select a from t # where b = 'x' and c = 2`, system)).toBe(
        'select a from t ?',
      );
      expect(sanitizeSql(`select [a b] from t where c = secret`, system)).toBe('select ?');
      expect(sanitizeSql(`select {fn now()}, x from t where c = secret`, system)).toBe('select ?');
      expect(sanitizeSql(`select a \\ secret from t`, system)).toBe('select a ?');
      expect(sanitizeSql(`select a from t where c = $x secret`, system)).toBe(
        'select a from t where c = ?',
      );
    }
  });

  test('a prefixed quote is unclassified, except N, X and B', () => {
    for (const system of unknown) {
      expect(sanitizeSql(`select E'it\\'s', secret`, system)).toBe('select ?');
      expect(sanitizeSql(`select _utf8'x', secret`, system)).toBe('select ?');
      expect(sanitizeSql(`select N'x', X'ff', b'01', secret`, system)).toBe(
        'select N?, X?, b?, secret',
      );
    }
  });

  test('plain SQL is read exactly as before', () => {
    expect(
      sanitizeSql(`select a, b::int from t where c = 'x' and d >= 2 and e = :id or f = ?`),
    ).toBe('select a, b::int from t where c = ? and d >= ? and e = :id or f = ?');
  });

  test('a summary stops at an unclassified construct', () => {
    expect(summarizeSql(`select a from t# where 1`, 'gcp.spanner')).toBe('SELECT t');
    expect(summarizeSql(`update #temp set a = 1`, 'gcp.spanner')).toBe('UPDATE');
  });

  test('known systems are unaffected', () => {
    expect(sanitizeSql(`select a from t # where b = 'x'`, 'mysql')).toBe('select a from t ');
    expect(sanitizeSql(`select [a b] from t where c = 'x'`, 'sqlite')).toBe(
      'select [a b] from t where c = ?',
    );
  });
});

describe("sanitizeSql(): E'' is Postgres only", () => {
  test("on Postgres and CockroachDB, E'..' takes backslash escapes", () => {
    for (const system of ['postgresql', 'cockroachdb'])
      expect(sanitizeSql(`select E'it\\'s secret', 'x'`, system)).toBe('select ?, ?');
  });

  test('elsewhere E is a word and the quote a plain string', () => {
    // SQLite reads `'it\'` as the string, then `s`; a plain string after it is still a literal.
    expect(sanitizeSql(`select E'a\\', 'secret'`, 'sqlite')).toBe('select E?, ?');
    expect(sanitizeSql(`select E'a\\', 'secret'`, 'microsoft.sql_server')).toBe('select E?, ?');
    expect(sanitizeSql(`select E'a\\', 'secret'`, 'oracle.db')).toBe('select E?, ?');
  });
});

describe('sanitizeSql(): placeholders and SQL Server money', () => {
  test('on SQL Server $1500 is a money literal, @0 a placeholder', () => {
    expect(
      sanitizeSql(
        'select * from t where price > $1500 and fee = $2.50 and id = @0',
        'microsoft.sql_server',
      ),
    ).toBe('select * from t where price > ? and fee = ? and id = @0');
  });

  test('elsewhere $1 is a placeholder', () => {
    expect(sanitizeSql('select * from t where id = $12', 'postgresql')).toBe(
      'select * from t where id = $12',
    );
  });

  test('?1, :1 and @0 are each one placeholder', () => {
    expect(sanitizeSql('select * from t where a = ?1 and b = :2 and c = @0', 'sqlite')).toBe(
      'select * from t where a = ?1 and b = :2 and c = @0',
    );
    expect(sanitizeSql('insert into t values (:1, :2)', 'oracle.db')).toBe(
      'insert into t values (:1, :2)',
    );
    expect(sanitizeSql('select * from t where a = ?12', 'gcp.spanner')).toBe(
      'select * from t where a = ?12',
    );
  });

  test('a slice or an absolute value is not a placeholder on Postgres', () => {
    expect(sanitizeSql('select arr[1:2], arr[a:3], @5, x::int from t', 'postgresql')).toBe(
      'select arr[?:?], arr[a:?], @?, x::int from t',
    );
  });
});

describe('sanitizeSql(): edges where systems read the same text differently', () => {
  test('on MySQL `--` is a comment only before a space or a control character', () => {
    for (const system of ['mysql', 'mariadb']) {
      // Two minus signs, then a string: the newline inside it doesn't end a comment.
      expect(sanitizeSql("select 1--'a\nsecret' from t", system)).toBe('select ?--? from t');
      expect(sanitizeSql('select 1 -- note\nfrom t', system)).toBe('select ? \nfrom t');
      expect(sanitizeSql('select 1 --\tnote', system)).toBe('select ? ');
      expect(sanitizeSql('select 1 --', system)).toBe('select ? ');
    }
  });

  test('on an unknown system a `--` before anything else fails closed', () => {
    for (const system of ['gcp.spanner', undefined]) {
      expect(sanitizeSql("select 1--'a\nsecret x'", system)).toBe('select ??');
      expect(sanitizeSql('select 1 -- note\nfrom t', system)).toBe('select ? \nfrom t');
    }
  });

  test('Postgres and MySQL have no `:1` placeholder: a slice bound is a number', () => {
    expect(sanitizeSql('select arr[:5], arr[1 :7] from t', 'postgresql')).toBe(
      'select arr[:?], arr[? :?] from t',
    );
    expect(sanitizeSql('select a from t where b = :5', 'mysql')).toBe(
      'select a from t where b = :?',
    );
    expect(sanitizeSql('select a from t where b = :5', 'gcp.spanner')).toBe(
      'select a from t where b = :?',
    );
  });

  test('SQL Server: `]]` inside a bracketed name, and money in any currency', () => {
    const mssql = 'microsoft.sql_server';

    expect(sanitizeSql("SELECT [a]]'b], 'secret' FROM t", mssql)).toBe("SELECT [a]]'b], ? FROM t");
    expect(sanitizeSql('SELECT €1500, £20, ¥7.5, $3, ₹.5 FROM t', mssql)).toBe(
      'SELECT ?, ?, ?, ?, ? FROM t',
    );
    // A symbol not followed by an amount is left alone.
    expect(sanitizeSql('SELECT [€] FROM t', mssql)).toBe('SELECT [€] FROM t');
  });

  test('on MySQL `$a$` is a name, not a dollar quote', () => {
    expect(sanitizeSql("select $a$, 'secret' from t", 'mysql')).toBe('select $a$, ? from t');
    expect(sanitizeSql("select $$x$$, 'y' from t", 'postgresql')).toBe('select ?, ? from t');
  });

  test('on an unknown system `$1` may be money, and a backslash in backticks is unclear', () => {
    for (const system of ['gcp.spanner', undefined]) {
      expect(sanitizeSql('select a from t where b = $1500 and c = €20', system)).toBe(
        'select a from t where b = ? and c = ?',
      );
      expect(sanitizeSql("select `a\\`, 'secret' from t", system)).toBe('select ?');
      expect(sanitizeSql("select `a`, 'secret' from t", system)).toBe('select `a`, ? from t');
    }
  });
});

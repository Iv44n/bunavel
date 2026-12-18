import {
  alternativeQuoted,
  blockCommentEnd,
  digitsEnd,
  dollarQuoted,
  isDigit,
  isWord,
  isWordStart,
  nestedCommentEnd,
  numberEnd,
  quoted,
} from './sql-token-ends';

/** What a stretch of SQL text is, as the scanner reads it. */
export type SqlToken =
  /** A keyword or a bare name (`select`, `users`, `t1`). */
  | 'word'
  /** A quoted name (`"users"`, `` `users` ``, `[users]`). */
  | 'name'
  /** A string literal (`'a'`, `E'a'`, `$$a$$`, a MySQL `"a"`). */
  | 'string'
  /** A number literal (`42`, `1.5e3`, `0xff`). */
  | 'number'
  /** A placeholder (`$1`, `?`, `?1`, `:id`, `:1`, `@p1`, `@0`). */
  | 'param'
  /** A comment (`-- a`, `/* a *\/`). */
  | 'comment'
  /** Anything else, one character at a time (`(`, `,`, `=`), whitespace included. */
  | 'other'
  /**
   * The rest of the text, from the first construct an `unknown` dialect can't classify (a
   * `[`, `#`, `{`, a backslash, a prefixed quote such as `q'`): read wrongly, it could turn
   * literals after it into names, so it is all one token, redacted whole.
   */
  | 'unclassified';

/**
 * How a database reads quotes. `standard` (Postgres, CockroachDB): double quotes delimit
 * names, `[` is an ordinary character. `mysql`: double quotes delimit strings, backslashes
 * escape. `sqlite`: a double-quoted word may be a string (SQLite reads one that names no
 * column as a string), so it is taken as one; `[name]` is a name. `mssql`: `[name]` is a name.
 * `oracle`: `q'[...]'` (any delimiter) is a string too. `unknown` (any other system, or none):
 * double quotes are taken as strings, the safe side, and the scanner fails closed: from the
 * first construct it can't classify, the rest of the text is one `unclassified` token.
 */
export type SqlDialect = 'standard' | 'mysql' | 'sqlite' | 'mssql' | 'oracle' | 'unknown';

/** The dialect of a `db.system.name`. */
export function dialectOf(system: string | undefined): SqlDialect {
  switch (system) {
    case 'mysql':
    case 'mariadb':
      return 'mysql';
    case 'sqlite':
      return 'sqlite';
    case 'microsoft.sql_server':
      return 'mssql';
    case 'oracle.db':
      return 'oracle';
    case 'postgresql':
    case 'cockroachdb':
      return 'standard';
    default:
      return 'unknown';
  }
}

/** Called per token with its kind and its bounds in the text; return false to stop. */
export type SqlVisitor = (token: SqlToken, start: number, end: number) => boolean | void;

/** Characters an `unknown` dialect reads as plain punctuation or whitespace. */
const PLAIN = new Set(' \t\n\r\f\v(),;.=<>+-*/%|&!~^:@?');

/** Quote prefixes every dialect reads the same: `N'..'` (national), `X'..'`, `B'..'`. */
const PLAIN_PREFIX = /^[nxb]$/i;

/**
 * Reads SQL text token by token, in one pass (linear in its length), quotes read as
 * `dialect` reads them (see SqlDialect). Only Postgres' `E'...'` strings take backslash
 * escapes outside MySQL.
 */
export function scanSql(text: string, dialect: SqlDialect, visit: SqlVisitor): void {
  const mysql = dialect === 'mysql';
  const unknown = dialect === 'unknown';
  // A backslash before a quote is ambiguous on MySQL, and on a system bunavel doesn't know.
  const backslash = mysql || unknown ? 'ambiguous' : false;
  const brackets = dialect === 'sqlite' || dialect === 'mssql';
  const doubleIsString = mysql || dialect === 'sqlite' || unknown;
  // Postgres and SQL Server nest block comments; for an unknown system nesting is the safe
  // reading (a comment read too long only drops text, one read too short keeps literals).
  const nests = dialect === 'standard' || dialect === 'mssql' || unknown;
  let i = 0;

  while (i < text.length) {
    const c = text.charCodeAt(i);
    const ch = text[i]!;
    let end = i + 1;
    let token: SqlToken = 'other';

    if (ch === "'") {
      end = quoted(text, i, "'", backslash);
      token = 'string';
    } else if ((ch === 'E' || ch === 'e') && text[i + 1] === "'" && dialect === 'standard') {
      end = quoted(text, i + 1, "'", 'escape');
      token = 'string';
    } else if (ch === '"') {
      end = quoted(text, i, '"', backslash);
      token = doubleIsString ? 'string' : 'name';
    } else if (ch === '`') {
      end = quoted(text, i, '`', false);
      // Some systems take backslash escapes in backticks: where it ends is unclear.
      token = unknown && text.slice(i, end).includes('\\') ? 'unclassified' : 'name';
    } else if (ch === '[' && brackets) {
      end = bracketEnd(text, i, dialect === 'mssql');
      token = 'name';
    } else if (ch === '-' && text[i + 1] === '-' && (!mysql || isSpace(text, i + 2))) {
      // On MySQL `--` starts a comment only before a space or a control character: `1--1` is
      // two minus signs. On an unknown system that reading is unclear, so it fails closed.
      const nl = text.indexOf('\n', i);

      end = nl === -1 ? text.length : nl;
      token = unknown && !isSpace(text, i + 2) ? 'unclassified' : 'comment';
    } else if ((dialect === 'mssql' || unknown) && currencyAmount(text, i)) {
      // SQL Server's money literals: `$1500`, `€1500`, `£20.5` (perhaps, on an unknown system).
      end = numberEnd(text, i + 1);
      token = 'number';
    } else if (ch === '#' && mysql) {
      const nl = text.indexOf('\n', i);

      end = nl === -1 ? text.length : nl;
      token = 'comment';
    } else if (ch === '/' && text[i + 1] === '*') {
      end = nests ? nestedCommentEnd(text, i) : blockCommentEnd(text, i);
      token = 'comment';
    } else if (ch === '$') {
      if (isDigit(text.charCodeAt(i + 1))) {
        // `$1` is a placeholder; on a system bunavel doesn't know it may be a money literal
        // (SQL Server's `$1500`), so it is redacted.
        end = unknown ? numberEnd(text, i + 1) : digitsEnd(text, i + 1);
        token = unknown ? 'number' : 'param';
      } else if (dialect === 'standard' || unknown) {
        // Dollar quotes are Postgres's: on MySQL `$a$` is a name.
        const d = dollarQuoted(text, i);

        if (d !== -1) {
          end = d;
          token = 'string';
        }
      }
    } else if (ch === '?') {
      // `?1` (SQLite's numbered placeholder) is one placeholder.
      end = digitsEnd(text, i + 1);
      token = 'param';
    } else if ((ch === ':' || ch === '@') && isWordStart(text.charCodeAt(i + 1))) {
      // `::int` is a cast, not a parameter.
      if (!(ch === ':' && text[i - 1] === ':')) {
        end = i + 1;

        while (end < text.length && isWord(text.charCodeAt(end))) end++;

        token = 'param';
      }
    } else if (numberedParam(text, i, dialect)) {
      // `:1` (Oracle, SQLite), `@0` (TypeORM on SQL Server).
      end = digitsEnd(text, i + 1);
      token = 'param';
    } else if (isDigit(c) || (ch === '.' && isDigit(text.charCodeAt(i + 1)))) {
      end = numberEnd(text, i);
      token = 'number';
    } else if (isWordStart(c)) {
      while (end < text.length && isWord(text.charCodeAt(end))) end++;

      token = 'word';

      if (
        dialect === 'oracle' &&
        text[end] === "'" &&
        end - i <= 2 &&
        /^n?q$/i.test(text.slice(i, end))
      ) {
        end = alternativeQuoted(text, end + 1);
        token = 'string';
      } else if (
        unknown &&
        (text[end] === "'" || text[end] === '"') &&
        !PLAIN_PREFIX.test(text.slice(i, end))
      ) {
        // A prefixed quote (`q'[..]'`, `E'..'`, `_utf8'..'`) reads differently per system.
        token = 'unclassified';
      }
    }

    if (unknown && token === 'other' && !PLAIN.has(ch)) token = 'unclassified';

    if (token === 'unclassified') end = text.length;

    if (visit(token, i, end) === false) return;

    i = end;
  }
}

/**
 * Whether a `:` or `@` at `i` starts a numbered placeholder (`:1` on Oracle and SQLite, `@0`).
 * Not after a word, `)` or `]` (`arr[1:2]` is a slice), nor `@` on Postgres (`@5` is an
 * absolute value). Postgres and MySQL have no `:1` (`arr[:5]` is a slice bound), and on an
 * unknown system it may be one, so it is read as a number there.
 */
function numberedParam(text: string, i: number, dialect: SqlDialect): boolean {
  const ch = text[i];

  if ((ch !== ':' && ch !== '@') || !isDigit(text.charCodeAt(i + 1))) return false;

  if (ch === '@') return dialect !== 'standard';

  if (dialect !== 'oracle' && dialect !== 'sqlite') return false;

  const before = text.charCodeAt(i - 1);

  return !(isWord(before) || text[i - 1] === ')' || text[i - 1] === ']' || text[i - 1] === ':');
}

/** Whether the character at `i` is a space or a control character, or the text ends there. */
function isSpace(text: string, i: number): boolean {
  const c = text.charCodeAt(i);

  return Number.isNaN(c) || c <= 32 || c === 127;
}

/** SQL Server's currency symbols, any of which may lead a money literal. */
const CURRENCY = new Set('$¢£¤¥৲৳฿៛₠₡₢₣₤₥₦₧₨₩₪₫€₭₮₯₰₱₲₳₴₵₶₷₸₹₺﷼﹩＄￠￡￥￦');

/** Whether a currency symbol at `i` leads an amount (`€1500`, `£.5`). */
function currencyAmount(text: string, i: number): boolean {
  if (!CURRENCY.has(text[i]!)) return false;

  const next = text.charCodeAt(i + 1);

  return isDigit(next) || (next === 46 && isDigit(text.charCodeAt(i + 2)));
}

/**
 * Where a bracketed name starting at `i` ends, past its `]`. On SQL Server `]]` inside it is
 * an escaped `]` (`[a]]b]` names `a]b`); SQLite has no escape.
 */
function bracketEnd(text: string, i: number, doubled: boolean): number {
  if (doubled) return quoted(text, i, ']', false);

  const close = text.indexOf(']', i);

  return close === -1 ? text.length : close + 1;
}

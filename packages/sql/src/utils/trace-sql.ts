import type { SQL } from 'bun';
import {
  type CallEnd,
  type Instrumentation,
  instrumentationHere,
  type ObservedCall,
} from '@bunavel/core/internal';
import type { SqlSpanTarget } from '../interfaces/sql-span-target.interface';
import { spanTargetOf } from './span-target';
import { isTemplate, remember, rememberText, statementOf } from './statement-text';

type Source = () => Instrumentation | undefined;
type AnyFn = (...args: unknown[]) => unknown;

/** Every handle traceSql() returned (and the transaction handles they passed on). */
const traced = new WeakSet<object>();

/** A failed query's end: the database's own error code as `db.response.status_code`. */
export function sqlErrorEnd(error: unknown): CallEnd {
  const errno = (error as { errno?: unknown } | null)?.errno;
  const code = typeof errno === 'string' || typeof errno === 'number' ? String(errno) : undefined;

  return code === undefined
    ? { error }
    : { error, attributes: { 'db.response.status_code': code } };
}

/**
 * The methods of a Bun.sql query that start it. (`values()`, `raw()` and `simple()` only set
 * how it runs, and return the query.)
 */
const STARTERS = ['then', 'catch', 'finally', 'execute', 'run', 'readable', 'writable'];

/** Defines `name` on `target` itself, over the method its prototype has. */
function own(target: object, name: string, value: AnyFn): void {
  Object.defineProperty(target, name, { configurable: true, writable: true, value });
}

/**
 * Makes `query` (a lazy Bun.sql query) an observed `db` call once it starts: when awaited,
 * `then()` is called or `execute()` runs it, whichever comes first. Whether to observe it is
 * decided then, before its statement text or its call is built (see
 * Instrumentation.accepts()). The call ends when Bun settles the query through its
 * `resolve()` or `reject()`; no handler is added to the query, so a rejection nobody handles
 * is reported (or not) exactly as for an untraced query. Its own methods defer to Bun's; the
 * query is Bun's own object, so it still nests in other queries and keeps every other method.
 */
function watch(
  query: unknown,
  source: Source,
  target: SqlSpanTarget,
  statement: () => string | undefined,
): void {
  if (typeof query !== 'object' || query === null) return;

  const proto = Object.getPrototypeOf(query) as Partial<Record<string, AnyFn>>;
  const { resolve, reject } = proto;

  // Not a query as this Bun version builds them: left untraced rather than guessed at.
  if (
    typeof proto.then !== 'function' ||
    typeof resolve !== 'function' ||
    typeof reject !== 'function'
  )
    return;

  let decided = false;
  let settled = false;
  let call: ObservedCall | undefined;

  /** Whether this invocation began the call (the first one to start the query, traced). */
  const begin = (): boolean => {
    // Started already (or settled by a path that didn't come through here): no span, rather
    // than one that would never end.
    if (decided || settled) return false;

    decided = true;

    const instrumentation = source();

    if (!instrumentation?.accepts('db')) return false;

    call = instrumentation.begin({
      kind: 'client',
      op: 'db',
      name: target.system,
      attributes: { ...target.attributes },
      statement: statement(),
    });

    return call !== undefined;
  };

  const end = (result: CallEnd) => {
    settled = true;

    const c = call;

    call = undefined;
    c?.end(result);
  };

  // Every method that can start the query begins the call first (Bun's own catch() and
  // finally() don't go through then(), and SQLite settles inside the method that starts it).
  for (const name of STARTERS) {
    const method = proto[name];

    if (typeof method !== 'function') continue;

    own(query, name, function (this: unknown, ...args: unknown[]) {
      const began = begin();

      try {
        return method.apply(this, args);
      } catch (error) {
        // Thrown rather than rejected, by the call that started it: it ends failed, and the
        // caller still gets the throw. (A later method throwing leaves a running query's call.)
        if (began) end(sqlErrorEnd(error));

        throw error;
      }
    });
  }

  own(query, 'resolve', function (this: unknown, ...args: unknown[]) {
    end({});

    return resolve.apply(this, args);
  });
  own(query, 'reject', function (this: unknown, ...args: unknown[]) {
    end(sqlErrorEnd(args[0]));

    return reject.apply(this, args);
  });
}

/** `args` with the callback (its last function) given a traced handle instead of Bun's. */
function tracedCallback(args: unknown[], traceHandle: (handle: SQL) => SQL): unknown[] {
  for (let i = args.length - 1; i >= 0; i--) {
    const fn = args[i];

    if (typeof fn !== 'function') continue;

    const copy = [...args];

    copy[i] = (handle: SQL, ...rest: unknown[]) => (fn as AnyFn)(traceHandle(handle), ...rest);

    return copy;
  }

  return args;
}

function wrap(raw: SQL, target: SqlSpanTarget, source: Source): SQL {
  if (traced.has(raw)) return raw;

  const again = (handle: SQL) => wrap(handle, target, source);
  const call = (name: keyof SQL) => raw[name] as unknown as AnyFn;
  const watching = () => source()?.wants('db') === true;

  const inTransaction =
    (name: keyof SQL) =>
    (...args: unknown[]) =>
      call(name)(...tracedCallback(args, again));
  const overrides: Record<string, unknown> = {
    unsafe: (text: string, ...rest: unknown[]) => {
      const query = call('unsafe')(text, ...rest);

      // Nested in a template, it is written as its text (remembered even before a tracer is
      // there: a fragment may outlive that).
      rememberText(query, text);

      if (watching()) watch(query, source, target, () => text);

      return query;
    },
    file: (...args: unknown[]) => {
      const query = call('file')(...args);

      if (watching()) watch(query, source, target, () => undefined);

      return query;
    },
    begin: inTransaction('begin'),
    transaction: inTransaction('transaction'),
    beginDistributed: inTransaction('beginDistributed'),
    distributed: inTransaction('distributed'),
    savepoint: inTransaction('savepoint' as keyof SQL),
    reserve: async (...args: unknown[]) => again((await call('reserve')(...args)) as SQL),
    // Bun resolves with the client itself: the traced one here.
    connect: async (...args: unknown[]) => {
      await call('connect')(...args);

      return proxy;
    },
  };

  const proxy: SQL = new Proxy(raw, {
    apply(fn, _this, args: unknown[]) {
      const out = Reflect.apply(fn, undefined, args);

      // What it stands for, should it be nested in a query traced later.
      remember(out, args);

      if (!watching()) return out;

      if (isTemplate(args[0])) watch(out, source, target, () => statementOf(out as object, target));

      return out;
    },
    get(fn, key) {
      if (typeof key === 'string' && Object.hasOwn(overrides, key) && key in fn)
        return overrides[key];

      return Reflect.get(fn, key);
    },
  });

  traced.add(proxy);

  return proxy;
}

/**
 * A Bun.sql client whose queries are observed `db` calls: spans under a TelemetryModule
 * tracer (`db.system.name`, `db.namespace`, `server.address`, `db.query.text` from the
 * statement, sanitized by the tracer; parameter values never). Without one a query costs a
 * check and a WeakMap entry (what it stands for, should it be nested in a traced query). Tagged templates, `unsafe()`, `file()`, and queries on the
 * handles `begin()`, `savepoint()` and `reserve()` pass on are all observed (the BEGIN,
 * COMMIT and SAVEPOINT statements Bun sends itself are not). It is the same client
 * otherwise (`instanceof SQL`, every method); closing either closes both.
 *
 * SqlModule's connections, and the clients DrizzleModule and PrismaModule open, are traced
 * already; call it on a `new SQL(...)` of your own. A traced client is returned as is.
 */
export function traceSql<T extends SQL>(sql: T, source: Source = instrumentationHere()): T {
  if (traced.has(sql)) return sql;

  return wrap(sql, spanTargetOf(sql), source) as T;
}

/** Whether `sql` came from traceSql() (or is a transaction handle a traced client passed on). */
export function isTracedSql(sql: unknown): boolean {
  return typeof sql === 'function' && traced.has(sql);
}

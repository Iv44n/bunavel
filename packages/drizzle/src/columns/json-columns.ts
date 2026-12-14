import { customType } from 'drizzle-orm/pg-core';

/*
 * Postgres `json` and `jsonb` columns for Drizzle on Bun.sql (drizzle-orm/bun-sql).
 *
 * Drizzle 0.45's own `json()` and `jsonb()` send `JSON.stringify(value)`. On a prepared
 * Bun.sql client (the default) Bun JSON-encodes a string bound to a `json`/`jsonb` parameter,
 * so the column holds a JSON string (`"{\"a\":1}"`), not the object. Their reader
 * `JSON.parse`s strings, which hides it until SQL looks inside (`->>`, `@>`, an index).
 *
 * These columns bind Bun.sql's `sql.json(value)` marker instead: Bun encodes the value once,
 * whatever its JSON type, prepared or not. Bun.sql decodes `json`/`jsonb` itself, so values
 * are read as they come (Drizzle's custom-type default). A top-level `null` is SQL NULL, as
 * with Drizzle's columns. They are for Bun.sql only: other drivers get the raw marker, so keep
 * Drizzle's own columns there. `.array()` fails on 0.45, which builds the array literal from
 * the markers; keep Drizzle's `jsonb().array()` there, which Bun.sql stores right.
 */

let marker: ((value: unknown) => unknown) | undefined;

/**
 * `sql.json(value)`, made without a client of the app's. The Postgres adapter recognizes its
 * own marker class when it binds a value to a json parameter, a class shared by every Postgres
 * client (a SQLite client's marker is another one, sent as a JSON string), and `sql.json` is
 * bound to its client. So a Postgres client that never connects makes it. The URL is
 * load-bearing: `Bun.sql` would parse `DATABASE_URL`, which may be missing or not Postgres.
 * Bun still parses the PG* environment variables when it builds the client.
 */
function makeMarker(): (value: unknown) => unknown {
  // Looked up on first write, not imported: drizzle-kit loads schemas under Node, where there is
  // no `bun` module, and only reads the columns' SQL types.
  if (typeof globalThis.Bun === 'undefined') {
    throw new Error(
      "bunavel/drizzle/pg json columns write through Bun.sql and need the Bun runtime; under Node, keep drizzle-orm's json() and jsonb()",
    );
  }

  try {
    return new globalThis.Bun.SQL('postgres://localhost').json;
  } catch (error) {
    throw new Error('bunavel/drizzle/pg json columns: could not build a Bun.sql Postgres client', {
      cause: error,
    });
  }
}

function toJsonParam(value: unknown): unknown {
  marker ??= makeMarker();

  return marker(value);
}

/**
 * A `jsonb` column that stores the value itself on Bun.sql (drizzle-orm 0.45's `jsonb()`
 * stores `JSON.stringify(value)` as a JSON string there). Type it with `.$type<T>()`:
 *
 *   import { jsonb } from 'bunavel/drizzle/pg';
 *
 *   export const orders = pgTable('orders', {
 *     id: serial('id').primaryKey(),
 *     address: jsonb('address').$type<Address>().notNull(),
 *   });
 */
export const jsonb = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => 'jsonb',
  toDriver: toJsonParam,
});

/** A `json` column that stores the value itself on Bun.sql; see `jsonb()`. */
export const json = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => 'json',
  toDriver: toJsonParam,
});

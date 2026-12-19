# @bunavel/store-kit

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own and not a
> `bunavel/*` entry: apps never import it.

The pieces bunavel's SQL-backed stores share on `Bun.sql` (Postgres, MySQL/MariaDB, SQLite): the
outbox, workflows, webhooks, session, idempotency and locks stores build on it.

- **Dialects**: `detectDialect()`, `adapterOf()`, `isSqlDialect()`.
- **Names**: `splitTableName()`, `quoteIdentifier()`, `prefixedTable()`, `siblingTable()`.
- **Migrations**: `MigrationRunner`, a versioned runner over a versions table per store: ordered
  steps per dialect, an optional database-wide lock (`withMigrationLock()`), `version()`, and
  `script()` for the `migrationSql()`-style DDL helpers and `bunavel outbox sql`.
- **Readiness**: `ReadyOnce`, a store's migrate-or-check run once before its first use, retried
  after a failure; `migrateByDefault()`.
- **Transactions**: `isBunTransaction()` and `outsideAppTransactions()` (SQLite's one
  connection).
- **Errors and rows**: `isMissingTable()`, `isCreateRace()`, `isDuplicateSchemaObject()`,
  `errnoOf()`, `codeOf()`, `affectedRows()`.

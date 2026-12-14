import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Injectable, inject } from 'bunavel';
import { APP_CONFIG } from '../config/config.constants';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS files (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL,
    name       TEXT NOT NULL,
    type       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    -- 0 while the bytes are being written: counted against the quota, not listed yet.
    ready      INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS files_owner ON files (owner_id, created_at);
`;

/** The app's SQLite database (bun:sqlite), created on first start. */
@Injectable()
export class DatabaseService {
  readonly db: Database;

  constructor() {
    const { databasePath } = inject(APP_CONFIG);

    if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

    this.db = new Database(databasePath, { strict: true, create: true });
    this.db.run('PRAGMA journal_mode = WAL');
    // Another process holding the write lock: wait up to 5 s for it instead of failing at once.
    this.db.run('PRAGMA busy_timeout = 5000');
    this.db.run(SCHEMA);
  }

  onApplicationShutdown() {
    this.db.close();
  }
}

import { Database } from 'bun:sqlite';
import { Injectable, inject, type OnApplicationShutdown } from 'bunavel';
import { DATABASE_PATH } from './database.constants';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    digest INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS users_created_at ON users (created_at);
`;

/** The app's SQLite database (bun:sqlite), created on first use and closed on shutdown. */
@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  readonly db = new Database(inject(DATABASE_PATH), { create: true, strict: true });

  constructor() {
    this.db.run('PRAGMA journal_mode = WAL');
    this.db.run(SCHEMA);
  }

  onApplicationShutdown() {
    this.db.close();
  }
}

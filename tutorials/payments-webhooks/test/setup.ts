import { afterAll } from 'bun:test';
import { dropTestDatabase, keepTestDatabaseForRun } from './support/database';

// Preloaded by bunfig.toml when `bun test` runs in this folder: the test files share one
// database, dropped once they have all run. (Run from elsewhere, each file drops its own.)
keepTestDatabaseForRun();
afterAll(dropTestDatabase);

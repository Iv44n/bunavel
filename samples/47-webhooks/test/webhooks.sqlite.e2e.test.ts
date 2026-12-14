import { shopSuite } from './shop-suite';

// An in-memory SQLite database: needs no service, so it always runs.
shopSuite('SQLite', () => ':memory:');

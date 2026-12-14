import { describe } from 'bun:test';
import { catsCacheSuite } from './cats.suite';

// No service needed: without a Redis URL the cache lives in process memory.
describe('cats API, memory cache', () => {
  catsCacheSuite(() => ({}));
});

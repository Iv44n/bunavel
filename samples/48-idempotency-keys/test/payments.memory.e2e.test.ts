import { describe } from 'bun:test';
import { paymentsSuite } from './payments.suite';

// No service needed: without a Redis URL the keys live in process memory.
describe('payments API, memory store', () => {
  paymentsSuite(() => ({}));
});

import type { StageNames } from '../resilience.types';

export const allNamed = (name: string): StageNames => ({
  circuitBreaker: name,
  bulkhead: name,
  outboundRateLimit: name,
});

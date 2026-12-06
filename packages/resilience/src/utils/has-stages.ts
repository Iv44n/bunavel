import type { Stages } from '../interfaces/stages.interface';

export const hasStages = (s: Stages) =>
  s.retry !== undefined ||
  s.breaker !== undefined ||
  s.rateLimiter !== undefined ||
  s.bulkhead !== undefined ||
  s.timeoutMs !== undefined;

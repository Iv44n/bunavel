import { z } from 'zod';

export const FaultsSchema = z.object({
  /** Fail this many calls in a row with a 503, then answer again. */
  failNext: z.number().int().min(0).max(100).default(0),
  /** Add this much latency (ms) to every call. */
  latencyMs: z.number().int().min(0).max(10_000).default(0),
  /** Fail every call until switched off again. */
  down: z.boolean().default(false),
});

export type FaultsDto = z.output<typeof FaultsSchema>;

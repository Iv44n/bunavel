import { defineQueue, type JobsOptions } from 'bunavel/queue';
import { z } from 'zod';

/** What happened on a day: computed once by `plan`, carried by every `send` job. */
const Summary = z.object({
  day: z.iso.date(),
  newcomers: z.array(z.string()),
  joined: z.number().int().positive(),
  members: z.number().int().positive(),
});

/**
 * The `digest` queue. `plan` runs once per day and adds one `send` job per subscriber, so a
 * failing address is retried on its own without holding up the rest.
 */
export const DigestQueue = defineQueue('digest', {
  plan: z.object({ day: z.iso.date() }),
  send: z.object({ userId: z.number().int().positive(), summary: Summary }),
});

/**
 * Options of every digest job. Settled jobs are kept two days, so a second instance's cron finds
 * the day's job and doesn't add another.
 */
export const digestJobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 2 * 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

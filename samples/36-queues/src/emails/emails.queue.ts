import { defineQueue } from 'bunavel/queue';
import { z } from 'zod';

/** The `emails` queue: its job names and the schema of each job's data. */
export const EmailsQueue = defineQueue('emails', {
  welcome: z.object({ to: z.email(), name: z.string().min(1) }),
  receipt: z.object({
    to: z.email(),
    // Part of the job id (receipt-<orderId>), so only letters, digits, _ and -.
    orderId: z.string().regex(/^[\w-]+$/),
    amount: z.number().positive(),
    currency: z.string().length(3).default('USD'),
  }),
});

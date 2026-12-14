import { eventType } from 'bunavel/inngest';
import { z } from 'zod';

export const userSignedUp = eventType('sample-53/user.signed-up', {
  schema: z.object({ userId: z.string(), email: z.email() }),
});

export const userActivated = eventType('sample-53/user.activated', {
  schema: z.object({ userId: z.string() }),
});

export const events = [userSignedUp, userActivated];

// Types the whole app: `send()` accepts only these names, each with its data.
declare module 'bunavel' {
  interface Register {
    inngestEvents: typeof events;
  }
}

import { z } from 'zod';

/** `lang` is read by the QueryResolver; it is listed so the schema accepts it. */
export const GreetingQuery = z.object({
  name: z.string().default('friend'),
  lang: z.string().optional(),
});

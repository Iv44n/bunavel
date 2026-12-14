import { z } from 'zod';
import { SHOP_EVENT_TYPES } from '../../config/webhooks.config';

export const CreateEndpointSchema = z.object({
  url: z.url(),
  /** The types to receive, or `['*']` for all of them. */
  eventTypes: z.array(z.enum([...SHOP_EVENT_TYPES, '*'])).min(1),
  description: z.string().max(200).optional(),
});

export type CreateEndpointDto = z.output<typeof CreateEndpointSchema>;

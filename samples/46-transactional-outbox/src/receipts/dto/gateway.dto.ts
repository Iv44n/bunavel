import { z } from 'zod';

export const GatewayDto = z.object({ status: z.enum(['up', 'down']) });

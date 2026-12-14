import { z } from 'zod';

export const LogLevelDto = z.object({
  level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']),
});

import { z } from 'zod';

export const CreateQuoteSchema = z.object({
  text: z.string().trim().min(1).max(200),
  author: z.string().trim().min(1).max(50),
});

export type CreateQuoteDto = z.output<typeof CreateQuoteSchema>;

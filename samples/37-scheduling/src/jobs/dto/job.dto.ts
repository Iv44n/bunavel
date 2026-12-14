import { z } from 'zod';

export const JobNameParams = z.object({ name: z.string().min(1) });

export const CreateReminderDto = z.object({
  message: z.string().min(1),
  delayMs: z.number().int().positive().max(86_400_000),
});

export type CreateReminder = z.output<typeof CreateReminderDto>;

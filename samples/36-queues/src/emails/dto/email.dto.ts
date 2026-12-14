import { z } from 'zod';
import { EmailsQueue } from '../emails.queue';

// The request bodies are the job schemas themselves.
export const SendWelcomeDto = EmailsQueue.jobs.welcome;
export const SendReceiptDto = EmailsQueue.jobs.receipt;

export const JobIdParams = z.object({ id: z.string().min(1) });

export type SendWelcome = z.input<typeof SendWelcomeDto>;
export type SendReceipt = z.input<typeof SendReceiptDto>;

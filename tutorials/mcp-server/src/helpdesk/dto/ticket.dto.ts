import { z } from 'zod';

export const TicketStatus = z.enum(['open', 'pending', 'closed']);
export const TicketPriority = z.enum(['low', 'normal', 'high', 'urgent']);
export const TicketId = z
  .string()
  .regex(/^T-\d+$/)
  .describe('A ticket id, such as T-1001');

export const SearchTicketsInput = z.object({
  query: z.string().max(200).optional().describe('Words to look for in the subject and messages'),
  status: TicketStatus.optional(),
  priority: TicketPriority.optional(),
});

export const TicketSummary = z.object({
  id: z.string(),
  subject: z.string(),
  customer: z.string(),
  status: TicketStatus,
  priority: TicketPriority,
});

export const SearchTicketsOutput = z.object({ tickets: z.array(TicketSummary) });

export const GetTicketInput = z.object({ id: TicketId });

export const AddReplyInput = z.object({
  id: TicketId,
  body: z.string().trim().min(1).max(5000).describe('The reply, as the customer will read it'),
});

export const SetStatusInput = z.object({ id: TicketId, status: TicketStatus });

export const DraftReplyArgs = z.object({
  ticket_id: TicketId,
  tone: z.enum(['friendly', 'formal']).optional().describe('friendly (default) or formal'),
});

export type SearchTicketsInput = z.output<typeof SearchTicketsInput>;
export type TicketSummary = z.output<typeof TicketSummary>;

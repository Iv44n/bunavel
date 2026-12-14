export type TicketStatus = 'open' | 'pending' | 'closed';

export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';

export interface TicketMessage {
  from: 'customer' | 'agent';
  author: string;
  body: string;
  at: string;
}

export interface Ticket {
  id: string;
  subject: string;
  customer: { name: string; email: string };
  status: TicketStatus;
  priority: TicketPriority;
  createdAt: string;
  messages: TicketMessage[];
}

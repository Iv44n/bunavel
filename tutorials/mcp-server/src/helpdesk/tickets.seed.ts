import type { Ticket } from './interfaces/ticket.interface';

/** Sample tickets, so the server has something to show the first time it starts. */
export const SEED_TICKETS: Ticket[] = [
  {
    id: 'T-1001',
    subject: 'Cannot log in after password reset',
    customer: { name: 'Maya Chen', email: 'maya@example.com' },
    status: 'open',
    priority: 'high',
    createdAt: '2026-12-10T09:12:00.000Z',
    messages: [
      {
        from: 'customer',
        author: 'Maya Chen',
        body: 'I reset my password this morning and now the login page says "invalid credentials".',
        at: '2026-12-10T09:12:00.000Z',
      },
    ],
  },
  {
    id: 'T-1002',
    subject: 'Invoice shows the wrong billing address',
    customer: { name: 'Omar Haddad', email: 'omar@example.com' },
    status: 'pending',
    priority: 'normal',
    createdAt: '2026-12-11T14:30:00.000Z',
    messages: [
      {
        from: 'customer',
        author: 'Omar Haddad',
        body: 'My December invoice still has our old office address. Can you correct it?',
        at: '2026-12-11T14:30:00.000Z',
      },
      {
        from: 'agent',
        author: 'Support',
        body: 'Thanks Omar, could you confirm the new address you would like on the invoice?',
        at: '2026-12-11T15:02:00.000Z',
      },
    ],
  },
  {
    id: 'T-1003',
    subject: 'Export to CSV times out',
    customer: { name: 'Lena Fischer', email: 'lena@example.com' },
    status: 'open',
    priority: 'urgent',
    createdAt: '2026-12-12T08:05:00.000Z',
    messages: [
      {
        from: 'customer',
        author: 'Lena Fischer',
        body: 'Exporting our 2026 orders to CSV fails after a minute with a timeout error.',
        at: '2026-12-12T08:05:00.000Z',
      },
    ],
  },
  {
    id: 'T-1004',
    subject: 'Feature request: dark mode',
    customer: { name: 'Sam Okafor', email: 'sam@example.com' },
    status: 'closed',
    priority: 'low',
    createdAt: '2026-12-01T17:45:00.000Z',
    messages: [
      {
        from: 'customer',
        author: 'Sam Okafor',
        body: 'Would love a dark mode for the dashboard.',
        at: '2026-12-01T17:45:00.000Z',
      },
    ],
  },
];

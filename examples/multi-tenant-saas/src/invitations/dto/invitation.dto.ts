import { z } from 'zod';
import { Email } from '../../accounts/dto/account.dto';

export const InvitationParams = z.object({ orgId: z.uuid(), invitationId: z.uuid() });

export const InviteBody = z.object({ email: Email, role: z.enum(['admin', 'member']) });

// `<invitation id>.<secret>`, as the email link carries it.
export const AcceptBody = z.object({
  token: z
    .string()
    .regex(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[\w-]{43}$/,
      'Malformed invitation token',
    ),
});

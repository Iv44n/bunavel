import { z } from 'zod';

/** Query values arrive as strings: coerce them, bound them and give defaults. */
export const ListUsersQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(50).default(10),
  role: z.enum(['member', 'admin']).optional(),
  sort: z.enum(['name', '-name']).default('name'),
});

export const UserParams = z.object({
  id: z.coerce.number().int().positive(),
});

/** Header names are lowercase. Header schemas only check: ctx.headers stays a Headers object. */
export const IdempotencyHeaders = z.object({
  'idempotency-key': z.uuid({ error: 'idempotency-key must be a UUID' }),
});

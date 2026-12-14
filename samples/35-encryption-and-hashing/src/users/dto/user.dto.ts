import { z } from 'zod';

export const CreateUser = z.object({
  email: z.email(),
  password: z.string().min(12).max(256),
  taxId: z.string().regex(/^\d{3}-\d{2}-\d{4}$/),
});

export const Login = z.object({ email: z.email(), password: z.string().min(1).max(256) });

export const ByEmail = z.object({ email: z.email() });

export type CreateUser = z.output<typeof CreateUser>;

import { z } from 'zod';

const email = z.email().transform((value) => value.toLowerCase());

export const RegisterDto = z.object({
  email,
  password: z.string().min(12).max(200),
});

export const LoginDto = z.object({
  email,
  password: z.string().min(1).max(200),
});

export type Credentials = z.output<typeof LoginDto>;

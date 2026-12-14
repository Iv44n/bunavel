import { z } from 'zod';

export const SignUpDto = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  name: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(200),
});

export const SignInDto = z.object({
  email: z.string().trim().toLowerCase(),
  password: z.string().max(200),
});

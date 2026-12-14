import { z } from 'zod';

export const SignUpDto = z
  .object({
    email: z.email(),
    password: z.string().min(8).max(128),
    name: z.string().trim().min(1).max(100),
  })
  .meta({ id: 'SignUp' });

export type SignUpDto = z.output<typeof SignUpDto>;

export const SignInDto = z
  .object({ email: z.email(), password: z.string().min(1).max(128) })
  .meta({ id: 'SignIn' });

export type SignInDto = z.output<typeof SignInDto>;

export const RefreshDto = z.object({ refreshToken: z.string().min(1) }).meta({ id: 'Refresh' });

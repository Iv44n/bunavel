import { z } from 'zod';

export const SignupDto = z.object({
  name: z.string().min(1).max(100),
  email: z.email(),
});

export const PreviewQuery = z.object({ name: z.string().default('Ada') });

export type Signup = z.output<typeof SignupDto>;

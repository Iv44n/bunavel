import { z } from 'zod';

/** Emails are compared lowercased everywhere: sign-in, invitations, acceptance. */
export const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** A display name: no control characters, so it is safe in an email subject. */
export const Name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}]+$/u, 'No control characters');

export const SignupBody = z.object({
  email: Email,
  name: Name,
  password: z.string().min(10).max(200),
});

export const LoginBody = z.object({ email: Email, password: z.string().max(200) });

import { z } from 'zod';

export const SignUpDto = z.object({
  // No control characters (line breaks, tabs...): the name goes into the email's To header.
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\p{Cc}]*$/u, 'Must not contain control characters'),
  email: z.string().trim().toLowerCase().pipe(z.email()),
});

// `<userId>.<signature>`: a SHA-256 HMAC in base64url is 43 characters of [A-Za-z0-9_-].
export const UnsubscribeQuery = z.object({ token: z.string().regex(/^\d{1,15}\.[\w-]{43}$/) });

export type SignUp = z.output<typeof SignUpDto>;

import { z } from 'zod';

/** An ID token from Google Identity Services (the `credential` of its sign-in callback). */
export const GoogleIdTokenDto = z
  .object({
    idToken: z.string().min(1).max(4096).describe('A Google ID token (a JWT)'),
    nonce: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe('The nonce the client passed to Google, if any: the token must carry it'),
  })
  .meta({ id: 'GoogleIdToken' });

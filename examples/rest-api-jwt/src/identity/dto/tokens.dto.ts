import { z } from 'zod';

/** What sign-up, sign-in and refresh answer with. */
export const TokenPair = z
  .object({
    tokenType: z.literal('Bearer'),
    accessToken: z.string().describe('A JWT: send it as `Authorization: Bearer <token>`'),
    expiresIn: z.number().int().describe('Seconds until the access token expires'),
    refreshToken: z.string().describe('Trade it, once, for a new pair at /auth/refresh'),
  })
  .meta({ id: 'TokenPair' });

export type TokenPair = z.output<typeof TokenPair>;

/** The claims the API reads from a verified access token. */
export const AccessTokenClaims = z.object({
  sub: z.string(),
  email: z.string(),
  name: z.string(),
  sid: z.string(),
  auth_time: z.number(),
});

/** ctx.user: who is calling, and which sign-in their token comes from. */
export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  sessionId: string;
  /** When they last signed in (not refreshed), in seconds since the epoch. */
  authTime: number;
}

export const Me = z
  .object({ id: z.string(), email: z.string(), name: z.string() })
  .meta({ id: 'Me' });

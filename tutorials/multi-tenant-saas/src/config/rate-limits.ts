import { minutes } from 'bunavel/throttler';

/** Requests per minute and client on ordinary routes. */
export const DEFAULT_LIMIT = 120;

/**
 * The strict limit on routes that guess passwords or tokens, or send email: sign-up, login,
 * inviting and accepting. `AUTH_RATE_LIMIT` changes it (default 10 a minute).
 */
export const authLimit = {
  ttl: minutes(1),
  limit: () => Number(process.env.AUTH_RATE_LIMIT ?? 10),
};

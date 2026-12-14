import { minutes, type ThrottlerModuleOptions } from 'bunavel/throttler';

/**
 * The limit on sign-up and sign-in, per client IP: AUTH_RATE_LIMIT requests a minute
 * (default 10), so passwords can't be guessed at speed. Behind a load balancer, set
 * TRUST_PROXY to the number of proxies in front of the app, or every client shares one count.
 */
export function authRateLimit(
  env: Record<string, string | undefined> = process.env,
): ThrottlerModuleOptions {
  const limit = Number(env.AUTH_RATE_LIMIT ?? 10);
  const proxies = Number(env.TRUST_PROXY ?? 0);

  if (!Number.isInteger(limit) || limit < 1) throw new Error('AUTH_RATE_LIMIT must be a count');

  if (!Number.isInteger(proxies) || proxies < 0) throw new Error('TRUST_PROXY must be a count');

  return {
    throttlers: [{ ttl: minutes(1), limit }],
    ...(proxies > 0 && { trustProxy: proxies }),
  };
}

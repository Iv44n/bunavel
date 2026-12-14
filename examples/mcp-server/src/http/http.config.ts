import { InjectionToken } from 'bunavel';

export interface HttpConfig {
  /** The bearer token MCP clients send. */
  token: string;
  /** Browser origins allowed to call the endpoint. Requests from any other Origin get a 403. */
  allowedOrigins: string[];
  /** Requests a minute per client IP. */
  rateLimit: number;
}

export const HTTP_CONFIG = new InjectionToken<HttpConfig>('HTTP_CONFIG');

const DEV_TOKEN = 'dev-mcp-token';

/** Addresses only this machine can reach: the development token is allowed there alone. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** A positive integer from the environment, or `fallback` when unset; anything else throws. */
function positiveInt(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;

  const n = Number(value);

  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);

  return n;
}

/**
 * Reads `MCP_TOKEN`, `MCP_ALLOWED_ORIGINS` and `MCP_RATE_LIMIT`. Production requires a token of 32 characters
 * or more (the `.env.example` placeholder is shorter on purpose); development on a loopback
 * address falls back to `dev-mcp-token`, with a warning.
 */
export function loadHttpConfig(env: Record<string, string | undefined> = process.env): HttpConfig {
  const production = env.NODE_ENV === 'production';
  const token = env.MCP_TOKEN ?? (production ? undefined : DEV_TOKEN);

  if (!token) throw new Error('MCP_TOKEN must be set in production');

  if (!env.MCP_TOKEN && env.HOST && !LOOPBACK.has(env.HOST)) {
    throw new Error(`MCP_TOKEN must be set to listen on ${env.HOST}`);
  }

  if (!env.MCP_TOKEN) {
    console.warn('MCP_TOKEN is not set: using the development token. Never expose this server.');
  }

  if (production && token.length < 32) throw new Error('MCP_TOKEN must be 32 characters or more');

  const allowedOrigins = (env.MCP_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    token,
    allowedOrigins,
    rateLimit: positiveInt('MCP_RATE_LIMIT', env.MCP_RATE_LIMIT, 300),
  };
}

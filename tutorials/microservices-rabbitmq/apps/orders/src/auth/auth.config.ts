import type { Context } from 'bunavel';
import type { User } from './interfaces/user.interface';

/** Tokens for local development only; production refuses to start without API_TOKENS. */
const DEV_TOKENS = 'dev-token-ada:ada,dev-token-grace:grace';

/** Addresses only this machine can reach: the development tokens are allowed there alone. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** Real tokens must be long enough that guessing one is hopeless. */
const MIN_TOKEN_LENGTH = 24;

/** Tokens are looked up by their SHA-256, so no comparison runs on the secret itself. */
const digest = (token: string) => new Bun.CryptoHasher('sha256').update(token).digest('hex');

/**
 * Reads `API_TOKENS` (`token:userId,token:userId`) into a map from token digest to user.
 * Outside production, on a loopback address, a missing value falls back to two development
 * users, with a warning.
 */
export function loadUsers(env: Record<string, string | undefined> = process.env) {
  if (!env.API_TOKENS && env.NODE_ENV === 'production') {
    throw new Error('API_TOKENS must be set in production');
  }

  if (!env.API_TOKENS && env.HOST && !LOOPBACK.has(env.HOST)) {
    throw new Error(`API_TOKENS must be set to listen on ${env.HOST}`);
  }

  if (!env.API_TOKENS) {
    console.warn('API_TOKENS is not set: using the development tokens. Never expose this server.');
  }

  const users = new Map<string, User>();

  for (const entry of (env.API_TOKENS ?? DEV_TOKENS).split(',')) {
    const [token, id] = entry.trim().split(':');

    if (!token || !id) throw new Error(`API_TOKENS: expected token:userId, got "${entry}"`);

    if (env.API_TOKENS && token.length < MIN_TOKEN_LENGTH) {
      throw new Error(`API_TOKENS: the token of ${id} is shorter than ${MIN_TOKEN_LENGTH}`);
    }

    users.set(digest(token), { id });
  }

  return users;
}

/** The AuthModule authenticator: a `Bearer` token in, the user it belongs to (or null) out. */
export function bearerAuthenticator(users: Map<string, User>) {
  return (ctx: Context): User | null => {
    const header = ctx.headers.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

    return token ? (users.get(digest(token)) ?? null) : null;
  };
}

import { Database } from 'bun:sqlite';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { admin } from 'better-auth/plugins';
import { bunPassword } from 'bunavel/auth/better-auth';
import type { AuthConfig } from './auth.config';

/**
 * The Better Auth instance: email and password accounts on bun:sqlite, hashed with
 * Bun.password (argon2id), and the admin plugin for an app-wide `user.role`. New users get the
 * `user` role; `admin` is granted out of band (see grant-admin.ts), never at sign-up.
 */
export async function createAuth(config: AuthConfig) {
  const auth = betterAuth({
    database: new Database(config.database),
    baseURL: config.baseURL,
    secret: config.secret,
    logger: { disabled: process.env.NODE_ENV === 'test' },
    emailAndPassword: { enabled: true, password: bunPassword() },
    plugins: [admin()],
  });

  // Creates Better Auth's tables on first boot (and adds columns a plugin needs).
  await (await getMigrations(auth.options)).runMigrations();

  return auth;
}

export type Auth = Awaited<ReturnType<typeof createAuth>>;

import { Database } from 'bun:sqlite';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { admin, organization } from 'better-auth/plugins';
import { createAccessControl } from 'better-auth/plugins/access';
import { defaultStatements as adminDefaults } from 'better-auth/plugins/admin/access';
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from 'better-auth/plugins/organization/access';
import type { BetterAuthPasswordHooks } from 'bunavel/auth/better-auth';

/** Static access control, declared the way Better Auth's docs recommend. */
export const statement = { ...defaultStatements, project: ['create', 'update', 'delete'] } as const;
export const adminStatement = adminDefaults;
export const ac = createAccessControl(statement);
export const roles = {
  member: ac.newRole({ project: ['create'], ...memberAc.statements }),
  admin: ac.newRole({ project: ['create', 'update'], ...adminAc.statements }),
  owner: ac.newRole({ project: ['create', 'update', 'delete'], ...ownerAc.statements }),
};

export async function createAuth() {
  const auth = betterAuth({
    database: new Database(':memory:'),
    secret: crypto.randomUUID() + crypto.randomUUID(),
    baseURL: 'http://localhost',
    logger: { disabled: true },
    emailAndPassword: { enabled: true },
    plugins: [admin(), organization({ ac, roles, dynamicAccessControl: { enabled: true } })],
  });

  await (await getMigrations(auth.options)).runMigrations();

  return auth;
}

export type TestAuth = Awaited<ReturnType<typeof createAuth>>;

/**
 * Email/password Better Auth on a given bun:sqlite database, so a test can
 * restart "the app" on the same data with a different password hook.
 * `password` omitted = Better Auth's default scrypt hashing.
 */
export async function createPasswordAuth(database: Database, password?: BetterAuthPasswordHooks) {
  const auth = betterAuth({
    database,
    secret: 'test-secret-test-secret-test-secret-0123456789',
    baseURL: 'http://localhost',
    logger: { disabled: true },
    emailAndPassword: { enabled: true, password },
  });

  await (await getMigrations(auth.options)).runMigrations();

  return auth;
}

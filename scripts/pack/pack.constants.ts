// Shared by the release assembly of the `bunavel` package (scripts/pack-bunavel.ts).

/** Where each internal package's `src/` lands inside the published package. */
export const INTERNAL_DIR = 'src/internal';

/** The default output folder, relative to the repo (gitignored through `dist/`). */
export const DEFAULT_OUT = 'dist/npm/bunavel';

/** The scope of the workspace packages that ship inside `bunavel`. */
export const SCOPE = '@bunavel/';

/** Files the assembly reads and rewrites as code. Everything else is copied as it is. */
export const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;

/** The extension dropped from rewritten specifiers, as the sources write relative imports. */
export const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/;

/**
 * String literals that name a workspace package outside an import, by file: package names in
 * messages and lookups (`missing('@bunavel/queue', ...)`). Any other `@bunavel/` literal fails
 * the assembly, as a specifier it can't see (`const s = '@bunavel/x'; import(s)`) would break.
 */
export const ALLOWED_LITERALS: Record<string, string[]> = {
  // UNDECLARED_LAZY_IMPORTS's key.
  'packages/cli/src/cli.constants.ts': ['@bunavel/mail'],
  // Finding @bunavel/* packages in a project (the monorepo layout).
  'packages/cli/src/utils/packages.ts': ['@bunavel/'],
  // CLI_SPECIFIERS: the config helpers' own specifier, recognized in bunavel.config.ts.
  'packages/cli/src/config/load-config.ts': ['@bunavel/cli/config'],
  // ADAPTER_NAME: the Prisma driver adapter's name.
  'packages/prisma/src/adapter/bun-sql-queryable.ts': ['@bunavel/prisma'],
  // missing() names, shown as bunavel/<name>.
  'packages/health/src/utils/peers.ts': [
    '@bunavel/sql',
    '@bunavel/redis',
    '@bunavel/storage',
    '@bunavel/outbox',
    '@bunavel/schedule',
    '@bunavel/queue',
    '@bunavel/drizzle',
    '@bunavel/microservices',
  ],
  'packages/health/src/utils/orm-peers.ts': [
    '@bunavel/prisma',
    '@bunavel/typeorm',
    '@bunavel/mongoose',
  ],
  'packages/outbox/src/utils/peers.ts': [
    '@bunavel/queue',
    '@bunavel/inngest',
    '@bunavel/events',
    '@bunavel/locks',
    '@bunavel/microservices',
  ],
};

/** The fields of packages/bunavel/package.json carried into the published one. */
export const CARRIED_FIELDS = [
  'name',
  'version',
  'description',
  'keywords',
  'homepage',
  'bugs',
  'repository',
  'license',
  'type',
  'bin',
  'exports',
  'engines',
] as const;

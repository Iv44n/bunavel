import {
  inject,
  Injectable,
  InjectionToken,
  Module,
  type DynamicModule,
  type ModuleImport,
  type Token,
} from '@bunavel/core';
import {
  Context,
  ForbiddenException,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type Register,
  type RequestContext,
  type User,
} from '@bunavel/http';
import { AuthModule, type AuthModuleOptions } from './auth.module';
import { Authenticator, resolveUser } from './authenticator';
import {
  Passwords,
  passwordHashAlgorithm,
  type LegacyPasswordVerifier,
  type PasswordHashOptions,
} from './passwords';

type PermissionBody = {
  permissions: Record<string, string[]>;
  organizationId?: string;
  userId?: string;
  role?: string;
};

/**
 * The slice of a Better Auth instance bunavel uses. Structural, so
 * `better-auth` stays an optional peer dependency. Results are typed `unknown`
 * and narrowed at runtime: Better Auth's endpoint generics vary with plugins
 * and versions, and matching them exactly would break on upgrades.
 * `hasPermission` exists with the organization plugin, `userHasPermission`
 * with the admin plugin.
 */
export interface BetterAuthLike {
  handler(req: Request): Promise<Response>;
  api: {
    getSession(input: { headers: Headers; returnHeaders: true }): Promise<unknown>;
    hasPermission?: (input: { headers: Headers; body: never }) => Promise<unknown>;
    userHasPermission?: (input: { headers?: Headers; body: never }) => Promise<unknown>;
  };
  /** Better Auth's options; only `basePath` is read. */
  options: unknown;
}

// ---------------------------------------------------------------- types

/**
 * Permission maps typed from your access-control statements, when registered:
 *
 *   const statement = { ...defaultStatements, project: ['create', 'update', 'delete'] } as const;
 *   declare module 'bunavel' {
 *     interface Register {
 *       permissions: typeof statement;            // organization plugin
 *       adminPermissions: typeof adminStatement;  // admin plugin
 *       session: typeof auth.$Infer.Session.session;
 *     }
 *   }
 *
 * Better Auth itself accepts any strings here; registering catches typos at compile time.
 */
type PermissionsOf<S> = { [K in keyof S]?: S[K] extends readonly (infer A)[] ? A[] : never };
export type OrgPermissions = Register extends { permissions: infer S }
  ? PermissionsOf<S>
  : Record<string, string[]>;
export type AdminPermissions = Register extends { adminPermissions: infer S }
  ? PermissionsOf<S>
  : Record<string, string[]>;
export type BetterAuthSession = Register extends { session: infer S } ? S : unknown;

// ---------------------------------------------------------------- authentication

const SESSION = Symbol.for('bunavel:auth:better-auth-session');

/**
 * Users produced by betterAuth() for one request, linked to that request so a
 * policy holding only the user can still check permissions with its session.
 * The user object is a fresh copy per request, so the link can't cross requests.
 */
const requestOfUser = new WeakMap<object, RequestContext>();

/**
 * AuthModule options backed by Better Auth: its handler is mounted at its
 * basePath (default /api/auth) and its session resolves ctx.user. Prefer
 * BetterAuthModule, which also provides BetterAuthPermissions.
 */
export function betterAuth(auth: BetterAuthLike): AuthModuleOptions {
  return {
    async authenticate(ctx: RequestContext) {
      let headers: Headers | null;
      let result: { user: unknown; session: unknown } | null;
      try {
        ({ headers, response: result } = asSessionResult(
          await auth.api.getSession({ headers: ctx.headers, returnHeaders: true }),
        ));
      } catch (error) {
        // Better Auth throws UNAUTHORIZED when a session vanished mid-refresh: that's anonymous, not a 500.
        if (hasStatus(error, 'UNAUTHORIZED')) return null;
        throw error;
      }
      // getSession rolls the session (and refreshes its cookie cache) via Set-Cookie;
      // forward those through ctx.cookies so they reach the response.
      for (const line of headers?.getSetCookie() ?? []) ctx.cookies.set(parseSetCookie(line));
      if (!result || typeof result.user !== 'object' || result.user === null) return null;
      ctx.state.set(SESSION, result.session);
      const user = { ...result.user };
      requestOfUser.set(user, ctx);
      return user as User;
    },
    mount: { path: basePathOf(auth.options), fetch: (req) => auth.handler(req) },
  };
}

/** The Better Auth session for this request (activeOrganizationId, impersonatedBy, ...), once ctx.user is resolved. */
export function currentSession<S = BetterAuthSession>(ctx: RequestContext): S | undefined {
  return ctx.state.get(SESSION) as S | undefined;
}

// ---------------------------------------------------------------- module

export const BETTER_AUTH = new InjectionToken<BetterAuthLike>('BETTER_AUTH');

@Module({})
class BetterAuthInstanceModule {}

/**
 * Better Auth wired into bunavel: mounts its handler, resolves ctx.user from
 * its session (AuthModule is configured for you), and provides
 * BetterAuthPermissions plus the instance itself (BETTER_AUTH). Global.
 *
 *   imports: [BetterAuthModule.forRoot({ auth })]
 */
@Module({})
export class BetterAuthModule {
  static forRoot(options: { auth: BetterAuthLike }): DynamicModule {
    return BetterAuthModule.build({
      module: BetterAuthInstanceModule,
      providers: [{ provide: BETTER_AUTH, useValue: options.auth }],
      exports: [BETTER_AUTH],
    });
  }

  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => BetterAuthLike | Promise<BetterAuthLike>;
  }): DynamicModule {
    return BetterAuthModule.build({
      module: BetterAuthInstanceModule,
      imports: options.imports ?? [],
      providers: [
        { provide: BETTER_AUTH, useFactory: options.useFactory, inject: options.inject ?? [] },
      ],
      exports: [BETTER_AUTH],
    });
  }

  private static build(instance: DynamicModule): DynamicModule {
    return {
      module: BetterAuthModule,
      global: true,
      imports: [
        instance,
        AuthModule.forRootAsync({
          imports: [instance],
          inject: [BETTER_AUTH],
          useFactory: (auth: BetterAuthLike) => betterAuth(auth),
        }),
      ],
      providers: [BetterAuthPermissions],
      exports: [BETTER_AUTH, BetterAuthPermissions],
    };
  }
}

// ---------------------------------------------------------------- permissions

type Subject = RequestContext | User;

/**
 * Note: a user object is tied to the request it came from. Don't keep one for
 * later (a queued job, a timer): it would re-check with that old request.
 *
 * Asks Better Auth, which owns roles: static roles from `ac.newRole`, dynamic
 * roles created at runtime (organization `dynamicAccessControl`), multiple
 * roles per member/user. Nothing is cached here, so role changes apply on the
 * next check. Pass the request ctx, or a user resolved from one (inside a policy).
 */
@Injectable()
export class BetterAuthPermissions {
  private readonly auth = inject(BETTER_AUTH);
  private readonly authenticator = inject(Authenticator);

  /**
   * Organization plugin: does the user's member role(s) grant these permissions
   * in the given organization (default: the session's active organization)?
   * Not a member, or no active organization → false.
   */
  async has(
    subject: Subject,
    permissions: OrgPermissions,
    options: { organizationId?: string } = {},
  ): Promise<boolean> {
    const ctx = await this.requestOf(subject);
    if (!ctx) return false;
    const check = this.auth.api.hasPermission;
    if (!check)
      throw new Error('BetterAuthPermissions.has() needs the Better Auth organization plugin');
    const body: PermissionBody = { permissions: permissions as Record<string, string[]> };
    if ('organizationId' in options) {
      // Better Auth treats a falsy id as "use the active organization": an explicit
      // but empty id must deny, never silently widen to another org.
      if (typeof options.organizationId !== 'string' || options.organizationId === '') return false;
      body.organizationId = options.organizationId;
    }
    return this.ask(() => check({ headers: ctx.headers, body: body as never }));
  }

  /**
   * Admin plugin: do the user's app-wide role(s) grant these permissions? Uses
   * the authoritative session (not the cookie cache), so a demotion applies at once.
   */
  async hasAdmin(subject: Subject, permissions: AdminPermissions): Promise<boolean> {
    const ctx = await this.requestOf(subject);
    if (!ctx) return false;
    const check = this.auth.api.userHasPermission;
    if (!check)
      throw new Error('BetterAuthPermissions.hasAdmin() needs the Better Auth admin plugin');
    return this.ask(() => check({ headers: ctx.headers, body: { permissions } as never }));
  }

  private async requestOf(subject: Subject): Promise<RequestContext | undefined> {
    if (isRequestContext(subject))
      return (await resolveUser(subject, this.authenticator)) === undefined ? undefined : subject;
    const ctx =
      typeof subject === 'object' && subject !== null ? requestOfUser.get(subject) : undefined;
    // Fail loudly: without its request there is no session to check against.
    if (!ctx) {
      throw new Error(
        'BetterAuthPermissions: pass the request ctx, or the exact ctx.user object for this request. ' +
          'Copies ({ ...user }), users from other sources, and users kept after their request ended cannot be checked.',
      );
    }
    return ctx;
  }

  private async ask(call: () => Promise<unknown>): Promise<boolean> {
    try {
      const result = await call();
      // Anything but an explicit { success: true } is a no.
      return (
        typeof result === 'object' &&
        result !== null &&
        'success' in result &&
        result.success === true
      );
    } catch (error) {
      // Better Auth reports these denials as errors; they mean "no". Anything else
      // (e.g. a BAD_REQUEST from a malformed permissions body) is a bug and surfaces.
      if (hasStatus(error, 'UNAUTHORIZED') || hasStatus(error, 'FORBIDDEN')) return false;
      if (hasStatus(error, 'BAD_REQUEST') && codeOf(error) === 'NO_ACTIVE_ORGANIZATION')
        return false;
      throw error;
    }
  }
}

// ---------------------------------------------------------------- guards

abstract class PermissionGuard implements CanActivate {
  protected readonly permissions = inject(BetterAuthPermissions);
  private readonly authenticator = inject(Authenticator);
  protected abstract check(ctx: Context): Promise<boolean>;

  async canActivate(ctx: Context): Promise<boolean> {
    if ((await resolveUser(ctx, this.authenticator)) === undefined)
      throw new UnauthorizedException();
    if (!(await this.check(ctx))) throw new ForbiddenException('Missing permission');
    return true;
  }
}

/**
 * Require organization permissions (static or dynamic roles), in the active
 * organization or one taken from the request. 401 without a user, 403 otherwise.
 *
 *   @HasPermission({ project: ['delete'] })
 *   @HasPermission({ project: ['create'] }, { organizationId: (ctx) => ctx.params.orgId })
 */
export function HasPermission(
  permissions: OrgPermissions,
  options: {
    organizationId?: (ctx: Context) => string | undefined | Promise<string | undefined>;
  } = {},
) {
  const guard = class extends PermissionGuard {
    protected async check(ctx: Context) {
      if (!options.organizationId) return this.permissions.has(ctx, permissions);
      // A resolver that finds no org (undefined, '', anything but a non-empty string)
      // denies; it must never fall back to the session's active organization.
      const organizationId = await options.organizationId(ctx);
      if (typeof organizationId !== 'string' || organizationId === '') return false;
      return this.permissions.has(ctx, permissions, { organizationId });
    }
  };
  Object.defineProperty(guard, 'name', { value: `HasPermission(${JSON.stringify(permissions)})` });
  return UseGuards(guard);
}

/** Require app-wide permissions from the admin plugin's roles. 401 without a user, 403 otherwise. */
export function HasAdminPermission(permissions: AdminPermissions) {
  const guard = class extends PermissionGuard {
    protected check(ctx: Context) {
      return this.permissions.hasAdmin(ctx, permissions);
    }
  };
  Object.defineProperty(guard, 'name', {
    value: `HasAdminPermission(${JSON.stringify(permissions)})`,
  });
  return UseGuards(guard);
}

// ---------------------------------------------------------------- passwords

/** Better Auth's `emailAndPassword.password` option. */
export interface BetterAuthPasswordHooks {
  hash(password: string): Promise<string>;
  verify(data: { hash: string; password: string }): Promise<boolean>;
}

/**
 * Better Auth's password hashing on Bun.password (argon2id by default):
 *
 *   betterAuth({ emailAndPassword: { enabled: true, password: bunPassword() } })
 *
 * New and changed passwords get argon2id (or bcrypt) hashes. Hashes Bun.password
 * can't verify, such as Better Auth's default scrypt ones, go to Better Auth's
 * own verifier, so existing users keep signing in and move to argon2id when they
 * next set, change or reset their password. Passwords are NFKC-normalized like
 * Better Auth's default, so the same input matches across keyboards and OSes;
 * when the normalized form fails, the raw input is tried too, for argon2/bcrypt
 * hashes made without normalization (imported, or from Passwords.hash).
 * Pass `fallback` to verify another legacy scheme instead.
 */
export function bunPassword(
  options: PasswordHashOptions & { fallback?: LegacyPasswordVerifier } = {},
): BetterAuthPasswordHooks {
  const { fallback = betterAuthVerify, ...hashOptions } = options;
  const passwords = new Passwords(hashOptions);
  return {
    hash: (password) => passwords.hash(password.normalize('NFKC')),
    async verify({ hash, password }) {
      // A missing hash (OAuth-only user) is a no, not an error or a fallback call.
      if (
        typeof hash !== 'string' ||
        hash === '' ||
        typeof password !== 'string' ||
        password === ''
      )
        return false;
      if (passwordHashAlgorithm(hash) !== null) {
        const normalized = password.normalize('NFKC');
        if (await passwords.verify(normalized, hash)) return true;
        // Hashes imported from elsewhere, or made with Passwords/hashPassword, are of the raw input.
        return normalized !== password && passwords.verify(password, hash);
      }
      // The fallback gets the password as typed: Better Auth's verifier normalizes it itself.
      return (await fallback(password, hash)) === true;
    },
  };
}

type HashVerifier = (data: { hash: string; password: string }) => Promise<boolean>;
let defaultVerifier: Promise<HashVerifier> | undefined;

/** Better Auth's default (scrypt) verifier, loaded on first use so better-auth stays optional. */
async function betterAuthVerify(password: string, hash: string): Promise<boolean> {
  defaultVerifier ??= import('better-auth/crypto').then((mod: unknown): HashVerifier => {
    const verify =
      typeof mod === 'object' && mod !== null && 'verifyPassword' in mod
        ? mod.verifyPassword
        : undefined;
    if (typeof verify !== 'function')
      throw new Error('bunPassword: better-auth/crypto has no verifyPassword export');
    return async (data) => (await verify(data)) === true;
  });
  // A failed load isn't cached: the next legacy verify tries again.
  defaultVerifier.catch(() => {
    defaultVerifier = undefined;
  });
  return (await defaultVerifier)({ hash, password });
}

// ---------------------------------------------------------------- helpers

/** Narrow getSession({ returnHeaders: true }) → { headers, response: { user, session } | null }. */
function asSessionResult(value: unknown): {
  headers: Headers | null;
  response: { user: unknown; session: unknown } | null;
} {
  if (typeof value !== 'object' || value === null || !('response' in value))
    throw new Error('Unexpected Better Auth getSession() result');
  const headers = 'headers' in value && value.headers instanceof Headers ? value.headers : null;
  const response = value.response;
  if (
    typeof response === 'object' &&
    response !== null &&
    'user' in response &&
    'session' in response
  )
    return { headers, response };
  return { headers, response: null };
}

function isRequestContext(value: unknown): value is RequestContext {
  return value instanceof Context;
}

const STATUS_CODES: Record<string, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
};

function hasStatus(error: unknown, status: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('status' in error && (error.status === status || error.status === STATUS_CODES[status]))
    return true;
  return 'statusCode' in error && error.statusCode === STATUS_CODES[status];
}

/** Better Auth's machine-readable error code (e.g. NO_ACTIVE_ORGANIZATION), if any. */
function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('body' in error)) return undefined;
  const body = error.body;
  return typeof body === 'object' &&
    body !== null &&
    'code' in body &&
    typeof body.code === 'string'
    ? body.code
    : undefined;
}

/**
 * Bun.Cookie.parse keeps the value percent-encoded while CookieMap encodes it
 * again on output, which would double-encode Better Auth's signed token (and
 * log the user out on the next request). Decode once so it round-trips exactly.
 */
function parseSetCookie(line: string): Bun.Cookie {
  const cookie = Bun.Cookie.parse(line);
  try {
    cookie.value = decodeURIComponent(cookie.value);
  } catch {
    // Not valid percent-encoding: keep it as-is.
  }
  return cookie;
}

function basePathOf(options: unknown): string {
  const basePath =
    typeof options === 'object' && options !== null && 'basePath' in options
      ? options.basePath
      : undefined;
  return typeof basePath === 'string' && basePath !== '' ? basePath : '/api/auth';
}

import { inject, Injectable } from '@bunavel/core';
import { BETTER_AUTH } from './auth.constants';
import type {
  AdminPermissions,
  AuthContext,
  OrgPermissions,
  PermissionBody,
  Subject,
} from './auth.types';
import { Authenticator } from './authenticator';
import { requestOfUser } from './better-auth.state';
import { resolveUser } from './user.resolver';
import { codeOf } from './utils/code-of.util';
import { credentialHeaders } from './utils/credential-headers.util';
import { hasStatus } from './utils/has-status.util';
import { isAuthContext } from './utils/is-auth-context.util';

/**
 * Note: a user object is tied to the request it came from. Don't keep one for
 * later (a queued job, a timer): it would re-check with that old request.
 *
 * Asks Better Auth, which owns roles: static roles from `ac.newRole`, dynamic
 * roles created at runtime (organization `dynamicAccessControl`), multiple
 * roles per member/user. Nothing is cached here, so role changes apply on the
 * next check. Pass the request ctx (any transport's: a resolver's, a gateway message's, a
 * microservice message's), or a user resolved from one (inside a policy).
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

    return this.ask(() => check({ headers: credentialHeaders(ctx), body: body as never }));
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

    return this.ask(() =>
      check({ headers: credentialHeaders(ctx), body: { permissions } as never }),
    );
  }

  private async requestOf(subject: Subject): Promise<AuthContext | undefined> {
    if (isAuthContext(subject))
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

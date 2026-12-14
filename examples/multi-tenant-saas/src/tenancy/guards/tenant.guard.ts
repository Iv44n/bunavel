import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  inject,
  type CanActivate,
  type Context,
} from 'bunavel';
import { Authenticator, resolveUser } from 'bunavel/auth';
import { z } from 'zod';
import { MIN_ROLE } from '../decorators/min-role.decorator';
import type { Membership, OrgRole } from '../interfaces/membership.interface';
import { MembershipsService } from '../memberships.service';
import { hasRole } from '../roles';

const MEMBERSHIP = Symbol('membership');
const OrgId = z.uuid();

/**
 * Resolves the organization of a `/orgs/:orgId/...` route from the signed-in user's
 * memberships. Someone who isn't a member gets a 404, the same answer as for an organization
 * that doesn't exist, so ids can't be probed. `@MinRole()` then checks the member's role.
 */
export class TenantGuard implements CanActivate {
  private readonly memberships = inject(MembershipsService);
  private readonly authenticator = inject(Authenticator);

  async canActivate(ctx: Context): Promise<boolean> {
    // The same once-per-request lookup AuthGuard uses, so this guard works on its own too.
    const user = await resolveUser(ctx, this.authenticator);

    if (!user) throw new UnauthorizedException();

    const orgId = OrgId.safeParse((ctx.params as { orgId?: string }).orgId);
    const membership = orgId.success ? await this.memberships.find(orgId.data, user.id) : undefined;

    if (!membership) throw new NotFoundException('Organization not found');

    const min = ctx.route.metadata.get(MIN_ROLE) as OrgRole | undefined;

    if (min && !hasRole(membership.role, min)) {
      throw new ForbiddenException(`This needs the ${min} role`);
    }

    ctx.state.set(MEMBERSHIP, membership);

    return true;
  }
}

/** The membership TenantGuard resolved: queries take the org id from here, never from input. */
export function currentMembership(ctx: Pick<Context, 'state'>): Membership {
  const membership = ctx.state.get(MEMBERSHIP) as Membership | undefined;

  if (!membership) throw new Error('currentMembership() needs @UseGuards(TenantGuard)');

  return membership;
}

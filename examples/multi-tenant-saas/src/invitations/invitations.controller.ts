import { Controller, Delete, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { Throttle } from 'bunavel/throttler';
import { authLimit } from '../config/rate-limits';
import { MinRole } from '../tenancy/decorators/min-role.decorator';
import { TenantGuard, currentMembership } from '../tenancy/guards/tenant.guard';
import { AcceptBody, InvitationParams, InviteBody } from './dto/invitation.dto';
import { InvitationsService } from './invitations.service';

@Controller('/orgs/:orgId/invitations')
@UseGuards(TenantGuard)
@MinRole('admin')
export class InvitationsController {
  private readonly invitations = inject(InvitationsService);

  // Each invitation sends an email, so this route has the strict limit too.
  @Post('/', { body: InviteBody })
  @Throttle({ default: authLimit })
  async invite(ctx: Ctx<'/', { body: typeof InviteBody }>) {
    const { email, role } = ctx.body;

    ctx.status(201);

    return this.invitations.invite(currentMembership(ctx), ctx.user!, email, role);
  }

  @Get('/')
  list(ctx: Ctx<'/'>) {
    return this.invitations.listOpen(currentMembership(ctx).orgId);
  }

  @Delete('/:invitationId', { params: InvitationParams })
  async revoke(ctx: Ctx<'/:invitationId', { params: typeof InvitationParams }>) {
    await this.invitations.revoke(currentMembership(ctx), ctx.params.invitationId);
    ctx.status(204);
  }
}

/** Accepting needs a signed-in user but no membership yet, so it lives outside /orgs/:orgId. */
@Controller('/invitations')
export class AcceptInvitationController {
  private readonly invitations = inject(InvitationsService);

  @Post('/accept', { body: AcceptBody })
  @Throttle({ default: authLimit })
  accept(ctx: Ctx<'/accept', { body: typeof AcceptBody }>) {
    return this.invitations.accept(ctx.user!, ctx.body.token);
  }
}

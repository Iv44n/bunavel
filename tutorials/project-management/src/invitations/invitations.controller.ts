import { Controller, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { Throttle, ThrottlerGuard, minutes } from 'bunavel/throttler';
import { IdParams } from '../common/id.schema';
import { InviteDto } from './dto/invitation.dto';
import { InvitationsService } from './invitations.service';

@Controller()
@UseGuards(AuthGuard)
export class InvitationsController {
  private readonly invitations = inject(InvitationsService);

  /** Always a 202 with the email back, whether or not it has an account yet. */
  @Post('/projects/:id/invitations', { params: IdParams, body: InviteDto })
  @UseGuards(ThrottlerGuard) // after AuthGuard: counted per user
  @Throttle({ default: { limit: 20, ttl: minutes(1) } })
  async invite(
    ctx: Ctx<'/projects/:id/invitations', { params: typeof IdParams; body: typeof InviteDto }>,
  ) {
    await this.invitations.invite(ctx.params.id, ctx.user!, ctx.body.email);
    ctx.status(202);

    return { email: ctx.body.email };
  }

  @Get('/invitations')
  list(ctx: Ctx<'/invitations'>) {
    return this.invitations.forUser(ctx.user!);
  }

  @Post('/invitations/:id/accept', { params: IdParams })
  accept(ctx: Ctx<'/invitations/:id/accept', { params: typeof IdParams }>) {
    return this.invitations.accept(ctx.params.id, ctx.user!);
  }
}

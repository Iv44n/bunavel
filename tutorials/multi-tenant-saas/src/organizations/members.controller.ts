import { Controller, Delete, Get, Patch, UseGuards, inject, type Ctx } from 'bunavel';
import { MinRole } from '../tenancy/decorators/min-role.decorator';
import { TenantGuard, currentMembership } from '../tenancy/guards/tenant.guard';
import { ChangeRoleBody, MemberParams } from './dto/organization.dto';
import { MembersService } from './members.service';

type WithMember = { params: typeof MemberParams };

@Controller('/orgs/:orgId/members')
@UseGuards(TenantGuard)
export class MembersController {
  private readonly members = inject(MembersService);

  @Get('/')
  list(ctx: Ctx<'/'>) {
    return this.members.list(currentMembership(ctx).orgId);
  }

  @Patch('/:userId', { params: MemberParams, body: ChangeRoleBody })
  @MinRole('owner')
  changeRole(ctx: Ctx<'/:userId', WithMember & { body: typeof ChangeRoleBody }>) {
    return this.members.changeRole(currentMembership(ctx), ctx.params.userId, ctx.body.role);
  }

  @Delete('/:userId', { params: MemberParams })
  @MinRole('admin')
  async remove(ctx: Ctx<'/:userId', WithMember>) {
    await this.members.remove(currentMembership(ctx), ctx.params.userId);
    ctx.status(204);
  }
}

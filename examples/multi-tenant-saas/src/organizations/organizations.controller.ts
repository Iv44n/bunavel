import { Controller, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { TenantGuard, currentMembership } from '../tenancy/guards/tenant.guard';
import { CreateOrgBody } from './dto/organization.dto';
import { OrganizationsService } from './organizations.service';

@Controller('/orgs')
export class OrganizationsController {
  private readonly orgs = inject(OrganizationsService);

  @Post('/', { body: CreateOrgBody })
  create(ctx: Ctx<'/', { body: typeof CreateOrgBody }>) {
    ctx.status(201);

    return this.orgs.create(ctx.user!.id, ctx.body.name);
  }

  // Only the user's own organizations: the list is scoped by membership.
  @Get('/')
  list(ctx: Ctx<'/'>) {
    return this.orgs.listFor(ctx.user!.id);
  }

  @Get('/:orgId')
  @UseGuards(TenantGuard)
  get(ctx: Ctx<'/:orgId'>) {
    const { orgId, role } = currentMembership(ctx);

    return this.orgs.get(orgId, role);
  }
}

import { Controller, Delete, Get, Patch, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { MinRole } from '../tenancy/decorators/min-role.decorator';
import { TenantGuard, currentMembership } from '../tenancy/guards/tenant.guard';
import { CreateProjectBody, ProjectParams, UpdateProjectBody } from './dto/project.dto';
import { ProjectsService } from './projects.service';

type WithProject = { params: typeof ProjectParams };

@Controller('/orgs/:orgId/projects')
@UseGuards(TenantGuard)
export class ProjectsController {
  private readonly projects = inject(ProjectsService);

  @Get('/')
  list(ctx: Ctx<'/'>) {
    return this.projects.list(currentMembership(ctx).orgId);
  }

  @Post('/', { body: CreateProjectBody })
  create(ctx: Ctx<'/', { body: typeof CreateProjectBody }>) {
    ctx.status(201);

    return this.projects.create(currentMembership(ctx), ctx.body);
  }

  @Get('/:projectId', { params: ProjectParams })
  get(ctx: Ctx<'/:projectId', WithProject>) {
    return this.projects.get(currentMembership(ctx).orgId, ctx.params.projectId);
  }

  @Patch('/:projectId', { params: ProjectParams, body: UpdateProjectBody })
  update(ctx: Ctx<'/:projectId', WithProject & { body: typeof UpdateProjectBody }>) {
    return this.projects.update(currentMembership(ctx), ctx.params.projectId, ctx.body);
  }

  // Members create and edit projects; deleting one takes an admin.
  @Delete('/:projectId', { params: ProjectParams })
  @MinRole('admin')
  async remove(ctx: Ctx<'/:projectId', WithProject>) {
    await this.projects.remove(currentMembership(ctx), ctx.params.projectId);
    ctx.status(204);
  }
}

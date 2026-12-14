import { Controller, Get, Patch, Post, inject, type Ctx } from 'bunavel';
import { Public, Roles } from 'bunavel/auth';
import {
  CreateResourceDto,
  ResourceIdParams,
  SlotsQuery,
  UpdateResourceDto,
} from './dto/resource.dto';
import { ResourcesService } from './resources.service';

@Controller('/resources')
export class ResourcesController {
  private readonly resources = inject(ResourcesService);

  @Get('/')
  @Public()
  findAll(ctx: Ctx<'/'>) {
    return this.resources.findAll(ctx.user?.role === 'staff');
  }

  @Get('/:id', { params: ResourceIdParams })
  @Public()
  findOne(ctx: Ctx<'/:id', { params: typeof ResourceIdParams }>) {
    return this.resources.findOne(ctx.params.id, ctx.user?.role === 'staff');
  }

  /** `?date=2027-03-28` is a day in the resource's own time zone, not the caller's. */
  @Get('/:id/slots', { params: ResourceIdParams, query: SlotsQuery })
  @Public()
  slots(ctx: Ctx<'/:id/slots', { params: typeof ResourceIdParams; query: typeof SlotsQuery }>) {
    return this.resources.freeSlots(ctx.params.id, ctx.query.date);
  }

  @Post('/', { body: CreateResourceDto })
  @Roles('staff')
  create(ctx: Ctx<'/', { body: typeof CreateResourceDto }>) {
    ctx.status(201);

    return this.resources.create(ctx.body);
  }

  @Patch('/:id', { params: ResourceIdParams, body: UpdateResourceDto })
  @Roles('staff')
  update(ctx: Ctx<'/:id', { params: typeof ResourceIdParams; body: typeof UpdateResourceDto }>) {
    return this.resources.update(ctx.params.id, ctx.body);
  }
}

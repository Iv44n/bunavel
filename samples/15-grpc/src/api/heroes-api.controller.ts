import { Controller, Get, Post, UseFilters, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { GrpcErrorFilter } from './filters/grpc-error.filter';
import { HeroesClientService } from './heroes-client.service';

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const ListQuery = z.object({ limit: z.coerce.number().int().min(0).max(100).default(0) });
const ShoutBody = z.object({ lines: z.array(z.string().min(1)).min(1).max(20) });

/** The HTTP face of the hero service; each route makes one gRPC call. */
@Controller('/heroes')
@UseFilters(GrpcErrorFilter)
export class HeroesApiController {
  private readonly heroes = inject(HeroesClientService);

  @Get('/', { query: ListQuery })
  findAll(ctx: Ctx<'/', { query: typeof ListQuery }>) {
    return this.heroes.findAll(ctx.query.limit);
  }

  @Get('/:id', { params: IdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    return this.heroes.findOne(ctx.params.id);
  }

  @Post('/shout', { body: ShoutBody })
  async shout(ctx: Ctx<'/shout', { body: typeof ShoutBody }>) {
    return { lines: await this.heroes.shout(ctx.body.lines) };
  }
}

import { Controller, Get, Post, UseFilters, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { CreateCatSchema } from '../cats/dto/create-cat.dto';
import { RpcErrorFilter } from './filters/rpc-error.filter';
import { ShelterService } from './shelter.service';

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const AdoptBody = z.object({ adopter: z.string().trim().min(1).max(50) });

/** The HTTP face of the shelter; every route calls the cats service. */
@Controller('/cats')
@UseFilters(RpcErrorFilter)
export class ShelterController {
  private readonly shelter = inject(ShelterService);

  @Get('/')
  findAll() {
    return this.shelter.findAll();
  }

  @Get('/:id', { params: IdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    return this.shelter.findOne(ctx.params.id);
  }

  @Post('/', { body: CreateCatSchema })
  async create(ctx: Ctx<'/', { body: typeof CreateCatSchema }>) {
    ctx.status(201);

    return this.shelter.create(ctx.body);
  }

  @Post('/:id/adoptions', { params: IdParams, body: AdoptBody })
  async adopt(ctx: Ctx<'/:id/adoptions', { params: typeof IdParams; body: typeof AdoptBody }>) {
    await this.shelter.adopt({ id: ctx.params.id, adopter: ctx.body.adopter });
    ctx.status(202);

    return { accepted: true };
  }
}

import { Controller, Delete, Get, Patch, Post, inject, type Ctx } from 'bunavel';
import { CatsService } from './cats.service';
import { AdoptCatDto, CatIdParams, CreateCatDto, UpdateCatDto } from './dto/cat.dto';

@Controller('/cats')
export class CatsController {
  private readonly cats = inject(CatsService);

  @Get('/')
  findAll() {
    return this.cats.findAll();
  }

  @Get('/:id', { params: CatIdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof CatIdParams }>) {
    return this.cats.findOne(ctx.params.id);
  }

  @Post('/', { body: CreateCatDto })
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    ctx.status(201);

    return this.cats.create(ctx.body);
  }

  @Patch('/:id', { params: CatIdParams, body: UpdateCatDto })
  update(ctx: Ctx<'/:id', { params: typeof CatIdParams; body: typeof UpdateCatDto }>) {
    return this.cats.update(ctx.params.id, ctx.body);
  }

  @Delete('/:id', { params: CatIdParams })
  remove(ctx: Ctx<'/:id', { params: typeof CatIdParams }>) {
    return this.cats.remove(ctx.params.id);
  }

  @Post('/:id/adopt', { params: CatIdParams, body: AdoptCatDto })
  adopt(ctx: Ctx<'/:id/adopt', { params: typeof CatIdParams; body: typeof AdoptCatDto }>) {
    return this.cats.adopt(ctx.params.id, ctx.body.ownerId);
  }
}

import { Controller, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { CatsService } from './cats.service';
import { AdoptCatDto, CatIdParams, CreateCatDto } from './dto/cat.dto';
import { UserGuard } from './guards/user.guard';

@Controller('/cats')
@UseGuards(UserGuard)
export class CatsController {
  private readonly cats = inject(CatsService);

  @Post('/', { body: CreateCatDto })
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    ctx.status(201);

    return this.cats.create(ctx.body);
  }

  @Get('/:id', { params: CatIdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof CatIdParams }>) {
    return this.cats.findOne(ctx.params.id);
  }

  @Post('/:id/adopt', { params: CatIdParams, body: AdoptCatDto })
  adopt(ctx: Ctx<'/:id/adopt', { params: typeof CatIdParams; body: typeof AdoptCatDto }>) {
    return { ...this.cats.adopt(ctx.params.id, ctx.body), requestId: ctx.requestId };
  }
}

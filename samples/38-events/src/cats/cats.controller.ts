import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { CatsService } from './cats.service';
import { AdoptCatDto, CatIdParams, CreateCatDto, VetVisitDto } from './dto/cat.dto';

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

  @Post('/:id/adopt', { params: CatIdParams, body: AdoptCatDto })
  adopt(ctx: Ctx<'/:id/adopt', { params: typeof CatIdParams; body: typeof AdoptCatDto }>) {
    return this.cats.adopt(ctx.params.id, ctx.body.owner);
  }

  @Post('/:id/vet-visits', { params: CatIdParams, body: VetVisitDto })
  visitVet(ctx: Ctx<'/:id/vet-visits', { params: typeof CatIdParams; body: typeof VetVisitDto }>) {
    return this.cats.visitVet(ctx.params.id, ctx.body);
  }
}

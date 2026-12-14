import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { CatsService } from './cats.service';
import { CatIdParams, CreateCatDto } from './dto/cat.dto';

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

  @Get('/:id/fee', { params: CatIdParams })
  fee(ctx: Ctx<'/:id/fee', { params: typeof CatIdParams }>) {
    return this.cats.fee(ctx.params.id);
  }

  // An invalid body is answered with 400 and messages in the request's language.
  @Post('/', { body: CreateCatDto })
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    ctx.status(201);

    return this.cats.create(ctx.body);
  }
}

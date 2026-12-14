import { Controller, Delete, Get, Post, inject, type Ctx } from 'bunavel';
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

  @Post('/', { body: CreateCatDto })
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    ctx.status(201);

    return this.cats.create(ctx.body);
  }

  @Delete('/:id', { params: CatIdParams })
  remove(ctx: Ctx<'/:id', { params: typeof CatIdParams }>) {
    return this.cats.remove(ctx.params.id);
  }
}

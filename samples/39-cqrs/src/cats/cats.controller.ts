import { Controller, Get, NotFoundException, Patch, Post, inject, type Ctx } from 'bunavel';
import { CommandBus, QueryBus } from 'bunavel/cqrs';
import { AdoptCat } from './commands/adopt-cat.command';
import { CreateCat } from './commands/create-cat.command';
import { RenameCat } from './commands/rename-cat.command';
import { AdoptCatDto, CatIdParams, CreateCatDto, ListCatsQuery, RenameCatDto } from './dto/cat.dto';
import { GetCatHistory } from './queries/get-cat-history.query';
import { GetCat } from './queries/get-cat.query';
import { ListCats } from './queries/list-cats.query';

/** Thin: writes go through the CommandBus, reads through the QueryBus. */
@Controller('/cats')
export class CatsController {
  private readonly commandBus = inject(CommandBus);
  private readonly queryBus = inject(QueryBus);

  @Get('/', { query: ListCatsQuery })
  findAll(ctx: Ctx<'/', { query: typeof ListCatsQuery }>) {
    return this.queryBus.execute(new ListCats(ctx.query.available));
  }

  @Get('/:id', { params: CatIdParams })
  async findOne(ctx: Ctx<'/:id', { params: typeof CatIdParams }>) {
    const cat = await this.queryBus.execute(new GetCat(ctx.params.id)); // Cat | undefined

    if (!cat) throw new NotFoundException(`Cat ${ctx.params.id} not found`);

    return cat;
  }

  @Get('/:id/history', { params: CatIdParams })
  history(ctx: Ctx<'/:id/history', { params: typeof CatIdParams }>) {
    return this.queryBus.execute(new GetCatHistory(ctx.params.id));
  }

  @Post('/', { body: CreateCatDto })
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    ctx.status(201);

    return this.commandBus.execute(new CreateCat(ctx.body.name));
  }

  @Post('/:id/adopt', { params: CatIdParams, body: AdoptCatDto })
  adopt(ctx: Ctx<'/:id/adopt', { params: typeof CatIdParams; body: typeof AdoptCatDto }>) {
    return this.commandBus.execute(new AdoptCat(ctx.params.id, ctx.body.owner));
  }

  @Patch('/:id', { params: CatIdParams, body: RenameCatDto })
  rename(ctx: Ctx<'/:id', { params: typeof CatIdParams; body: typeof RenameCatDto }>) {
    return this.commandBus.execute(new RenameCat(ctx.params.id, ctx.body.name));
  }
}

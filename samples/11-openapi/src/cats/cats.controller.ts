import {
  Controller,
  Delete,
  Get,
  NotFoundException,
  Post,
  UseGuards,
  inject,
  type Ctx,
} from 'bunavel';
import {
  ApiCreatedResponse,
  ApiExcludeEndpoint,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from 'bunavel/openapi';
import { ApiKeyGuard } from '../common/guards/api-key.guard';
import { CatsService } from './cats.service';
import { Cat, CatParams, CreateCatDto, ListCatsQuery } from './dto/cat.dto';

@Controller('cats')
@ApiTags('Cats')
export class CatsController {
  private readonly cats = inject(CatsService);

  // Parameters and bodies come from the route's schemas; responses are declared.
  @Get('/', { query: ListCatsQuery })
  @ApiOperation({ summary: 'List cats' })
  @ApiOkResponse({ type: Cat, isArray: true })
  list(ctx: Ctx<'/', { query: typeof ListCatsQuery }>) {
    return this.cats.findAll(ctx.query.breed, ctx.query.limit);
  }

  @Get('/:id', { params: CatParams })
  @ApiOperation({ summary: 'Find a cat' })
  @ApiOkResponse({ type: Cat })
  @ApiNotFoundResponse()
  find(ctx: Ctx<'/:id', { params: typeof CatParams }>) {
    const cat = this.cats.findOne(ctx.params.id);

    if (!cat) throw new NotFoundException(`Cat ${ctx.params.id} not found`);

    return cat;
  }

  // Behind a guard: documented with the `security` option's requirement, plus 401 and 403.
  @Post('/', { body: CreateCatDto })
  @UseGuards(ApiKeyGuard)
  @ApiOperation({ summary: 'Add a cat' })
  @ApiCreatedResponse({ type: Cat })
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    ctx.status(201);

    return this.cats.create(ctx.body);
  }

  @Delete('/:id', { params: CatParams })
  @UseGuards(ApiKeyGuard)
  @ApiOperation({ summary: 'Remove a cat', deprecated: true })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  remove(ctx: Ctx<'/:id', { params: typeof CatParams }>) {
    if (!this.cats.remove(ctx.params.id)) throw new NotFoundException();
  }

  @Get('/internal/stats')
  @ApiExcludeEndpoint()
  stats() {
    return { count: this.cats.findAll(undefined, 100).length };
  }
}

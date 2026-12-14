import {
  Controller,
  Delete,
  Get,
  NotFoundException,
  Post,
  UseFilters,
  UseGuards,
  UseInterceptors,
  inject,
  type Ctx,
} from 'bunavel';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { AuthGuard } from '../common/guards/auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { LoggingInterceptor } from '../common/interceptors/logging.interceptor';
import { CatsService } from './cats.service';
import { CatParams } from './dto/cat-params.dto';
import { CreateCatDto } from './dto/create-cat.dto';
import { ListCatsQuery } from './dto/list-cats-query.dto';

@Controller('cats')
@UseGuards(AuthGuard, RolesGuard)
@UseInterceptors(LoggingInterceptor)
@UseFilters(HttpExceptionFilter)
export class CatsController {
  private readonly catsService = inject(CatsService);

  @Post('/', { body: CreateCatDto })
  @Roles('admin')
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    const cat = this.catsService.create(ctx.body);

    ctx.status(201).header('location', `/cats/${cat.id}`);

    return cat;
  }

  @Get('/', { query: ListCatsQuery })
  @Public()
  findAll(ctx: Ctx<'/', { query: typeof ListCatsQuery }>) {
    return this.catsService.findAll(ctx.query.limit);
  }

  /** Any signed-in user. `ctx.user` is typed from the Register augmentation. */
  @Get('/me')
  me(ctx: Ctx<'/me'>) {
    return { user: ctx.user?.name, roles: ctx.user?.roles };
  }

  @Get('/:id', { params: CatParams })
  @Public()
  findOne(ctx: Ctx<'/:id', { params: typeof CatParams }>) {
    const cat = this.catsService.findOne(ctx.params.id);

    if (!cat) throw new NotFoundException(`Cat ${ctx.params.id} not found`);

    return cat;
  }

  @Delete('/:id', { params: CatParams })
  @Roles('admin')
  remove(ctx: Ctx<'/:id', { params: typeof CatParams }>) {
    if (!this.catsService.remove(ctx.params.id)) {
      throw new NotFoundException(`Cat ${ctx.params.id} not found`);
    }
  }
}

import {
  Controller,
  Get,
  NotFoundException,
  VERSION_NEUTRAL,
  Version,
  inject,
  type Ctx,
} from 'bunavel';
import { CatsService } from './cats.service';
import { CatParams } from './dto/cat-params.dto';

// Every route in the class is version 1 unless it says otherwise.
@Controller({ path: 'cats', version: '1' })
export class CatsController {
  private readonly cats = inject(CatsService);

  /** v1: a bare array of names. */
  @Get('/')
  listV1() {
    return this.cats.findAll().map((cat) => cat.name);
  }

  /** v2 and v3: full objects in an envelope. */
  @Get('/')
  @Version(['2', '3'])
  listV2(ctx: Ctx<'/'>) {
    return { version: ctx.route.version, data: this.cats.findAll() };
  }

  /** VERSION_NEUTRAL overrides the class's '1': one handler for every version. */
  @Get('/:id', { params: CatParams })
  @Version(VERSION_NEUTRAL)
  findOne(ctx: Ctx<'/:id', { params: typeof CatParams }>) {
    const cat = this.cats.findOne(ctx.params.id);

    if (!cat) throw new NotFoundException(`Cat ${ctx.params.id} not found`);

    return cat;
  }
}

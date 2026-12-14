import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { trace } from 'bunavel/telemetry';
import { CatsService } from './cats.service';
import { AdoptCatDto, CatIdParams } from './dto/cat.dto';

@Controller('/cats')
export class CatsController {
  private readonly cats = inject(CatsService);

  @Get('/')
  findAll() {
    return this.cats.findAll();
  }

  /** Also returns the trace id, so a client can quote it in a bug report. */
  @Get('/:id', { params: CatIdParams })
  async findOne(ctx: Ctx<'/:id', { params: typeof CatIdParams }>) {
    const cat = await this.cats.findOne(ctx.params.id);

    return { ...cat, traceId: trace.activeContext()?.traceId };
  }

  @Post('/:id/adopt', { params: CatIdParams, body: AdoptCatDto })
  adopt(ctx: Ctx<'/:id/adopt', { params: typeof CatIdParams; body: typeof AdoptCatDto }>) {
    return this.cats.adopt(ctx.params.id, ctx.body.adopter);
  }
}

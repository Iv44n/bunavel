import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { hotState } from '../common/hot-state';
import { VERSION } from '../version';
import { TickerService } from './ticker.service';
import { VisitsService } from './visits.service';

@Controller()
export class VisitsController {
  private readonly visits = inject(VisitsService);
  private readonly ticker = inject(TickerService);

  @Get('/')
  status() {
    return {
      version: VERSION, // module code: the new value after each reload
      boots: hotState('boots', () => ({ count: 0 })).count, // counted in main.ts
      visits: this.visits.all(), // hot state: kept across reloads
      ticks: this.ticker.ticks,
    };
  }

  @Post('/visits/:page')
  visit(ctx: Ctx<'/visits/:page'>) {
    return { page: ctx.params.page, count: this.visits.record(ctx.params.page) };
  }
}

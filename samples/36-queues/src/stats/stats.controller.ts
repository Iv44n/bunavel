import { Controller, Get, inject } from 'bunavel';
import { StatsService } from './stats.service';

@Controller('/stats')
export class StatsController {
  private readonly stats = inject(StatsService);

  @Get('/')
  list() {
    return this.stats.snapshots;
  }
}

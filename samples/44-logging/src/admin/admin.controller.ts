import { Controller, Get, Put, UseGuards, inject, type Ctx } from 'bunavel';
import { Logger } from 'bunavel/logger';
import { LogLevelDto } from './dto/log-level.dto';
import { AdminGuard } from './guards/admin.guard';

/** Reads and changes the log level at runtime, for every logger of the app. Admins only. */
@Controller('/admin/log-level')
@UseGuards(AdminGuard)
export class AdminController {
  private readonly log = inject(Logger);

  @Get('/')
  get() {
    return { level: this.log.level };
  }

  @Put('/', { body: LogLevelDto })
  set(ctx: Ctx<'/', { body: typeof LogLevelDto }>) {
    this.log.level = ctx.body.level;

    return { level: this.log.level };
  }
}

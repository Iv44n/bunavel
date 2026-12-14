import { Controller, Post, inject, type Ctx } from 'bunavel';
import { ReportParams } from './dto/report.dto';
import { ReportsService } from './reports.service';

@Controller('/reports')
export class ReportsController {
  private readonly reports = inject(ReportsService);

  @Post('/:name/rebuild', { params: ReportParams })
  rebuild(ctx: Ctx<'/:name/rebuild', { params: typeof ReportParams }>) {
    return this.reports.rebuild(ctx.params.name);
  }
}

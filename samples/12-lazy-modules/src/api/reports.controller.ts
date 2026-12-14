import { Controller, Get, LazyModuleLoader, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { LoadLog } from '../core/load-log.service';

const ReportParams = z.object({ kind: z.enum(['sales', 'summary']) });

@Controller()
export class ReportsController {
  private readonly loader = inject(LazyModuleLoader);
  private readonly log = inject(LoadLog);

  @Get('/reports/:kind', { params: ReportParams })
  async report(ctx: Ctx<'/reports/:kind', { params: typeof ReportParams }>) {
    // The dynamic import keeps the reports files out of the boot path. No file imports them
    // statically, not even for the ReportsService token: it comes from the same import.
    const { reportsModule, ReportsService } = await import('../reports/reports.module');
    const reports = await this.loader.load(() => reportsModule); // loads once, then cached

    const service = reports.get(ReportsService); // a ModuleRef's get() may return undefined

    if (!service) throw new Error('ReportsModule does not provide ReportsService');

    return service.build(ctx.params.kind);
  }

  @Get('/status')
  status() {
    return { events: this.log.events };
  }
}

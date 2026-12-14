import { Controller, Put, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { MaintenanceService } from './maintenance.service';

const MaintenanceBody = z.object({ enabled: z.boolean() });

@Controller('/maintenance')
export class MaintenanceController {
  private readonly maintenance = inject(MaintenanceService);

  @Put('/', { body: MaintenanceBody })
  set(ctx: Ctx<'/', { body: typeof MaintenanceBody }>) {
    this.maintenance.set(ctx.body.enabled);

    return { enabled: this.maintenance.enabled };
  }
}

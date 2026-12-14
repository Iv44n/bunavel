import { Controller, Get, UseGuards, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { MinRole } from '../tenancy/decorators/min-role.decorator';
import { TenantGuard, currentMembership } from '../tenancy/guards/tenant.guard';
import { AuditService } from './audit.service';

const AuditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z
    .string()
    .regex(/^\d{1,18}$/)
    .optional(),
});

@Controller('/orgs/:orgId/audit')
@UseGuards(TenantGuard)
export class AuditController {
  private readonly audit = inject(AuditService);

  // Admins and the owner read the log; members don't.
  @Get('/', { query: AuditQuery })
  @MinRole('admin')
  list(ctx: Ctx<'/', { query: typeof AuditQuery }>) {
    return this.audit.list(currentMembership(ctx).orgId, ctx.query);
  }
}

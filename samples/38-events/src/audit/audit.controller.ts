import { Controller, Get, inject } from 'bunavel';
import { AuditListener } from './audit.listener';

@Controller('/audit')
export class AuditController {
  private readonly audit = inject(AuditListener);

  @Get('/')
  find() {
    return { entries: this.audit.entries, counts: this.audit.counts };
  }
}

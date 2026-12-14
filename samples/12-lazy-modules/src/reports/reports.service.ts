import { Injectable, inject, type OnModuleInit } from 'bunavel';
import { LoadLog } from '../core/load-log.service';
import { REPORT_OPTIONS } from './interfaces/report-options.interface';

const SALES = [
  { month: '2026-10', total: 1200 },
  { month: '2026-11', total: 1850 },
  { month: '2026-12', total: 990 },
];

/** Stands in for a feature with heavy dependencies (a PDF library, an analytics SDK...). */
@Injectable()
export class ReportsService implements OnModuleInit {
  private readonly options = inject(REPORT_OPTIONS);
  private readonly log = inject(LoadLog);

  // Runs when the module is loaded, not at boot.
  async onModuleInit() {
    await Bun.sleep(50); // pretend to warm up something slow
    this.log.add('ReportsModule loaded');
  }

  build(kind: 'sales' | 'summary') {
    const total = SALES.reduce((sum, row) => sum + row.total, 0);

    return kind === 'sales'
      ? { kind, currency: this.options.currency, rows: SALES }
      : { kind, currency: this.options.currency, total, months: SALES.length };
  }
}

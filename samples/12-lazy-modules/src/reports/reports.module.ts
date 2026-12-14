import { Module, type DynamicModule } from 'bunavel';
import { REPORT_OPTIONS, type ReportOptions } from './interfaces/report-options.interface';
import { ReportsService } from './reports.service';

// Providers only: a lazily loaded module can't declare controllers.
@Module({
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {
  static forRoot(options: ReportOptions): DynamicModule {
    return {
      module: ReportsModule,
      providers: [{ provide: REPORT_OPTIONS, useValue: options }],
    };
  }
}

// Created once: LazyModuleLoader caches by this object, so every load() returns the same module.
export const reportsModule = ReportsModule.forRoot({ currency: 'EUR' });

export { ReportsService };

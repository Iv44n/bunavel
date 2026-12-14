import { Module, type DynamicModule } from 'bunavel';
import { ExportLog } from './export-log';
import { ExportSchedule } from './export-schedule';
import { ExportsController } from './exports.controller';
import { ExportsService } from './exports.service';

@Module({})
export class ExportsModule {
  /** `everyMs`: how often the export is scheduled; 0 schedules nothing. */
  static forRoot(everyMs: number): DynamicModule {
    return {
      module: ExportsModule,
      controllers: [ExportsController],
      providers: [
        { provide: ExportSchedule, useValue: new ExportSchedule(everyMs) },
        ExportLog,
        ExportsService,
      ],
    };
  }
}

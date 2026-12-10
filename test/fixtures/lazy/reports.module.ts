// A module only ever loaded lazily (test/lazy-modules.test.ts): reading this file is the
// first sign it was loaded.
import { Module, inject } from 'bunavel';
import { SharedClock } from './shared';

export const reportsLog: string[] = [];
reportsLog.push('file read');

export class ReportsService {
  private readonly clock = inject(SharedClock);
  constructor() {
    reportsLog.push('ReportsService built');
  }
  onModuleInit() {
    reportsLog.push('ReportsService.onModuleInit');
  }
  onApplicationBootstrap() {
    reportsLog.push('ReportsService.onApplicationBootstrap');
  }
  onModuleDestroy() {
    reportsLog.push('ReportsService.onModuleDestroy');
  }
  build(): string {
    return `report at ${this.clock.now()}`;
  }
}

@Module({ providers: [ReportsService], exports: [ReportsService] })
export class ReportsModule {}

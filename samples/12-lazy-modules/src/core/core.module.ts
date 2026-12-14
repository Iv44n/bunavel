import { Module } from 'bunavel';
import { LoadLog } from './load-log.service';

// Global, so a lazily loaded module can inject LoadLog without importing CoreModule.
@Module({
  providers: [LoadLog],
  exports: [LoadLog],
  global: true,
})
export class CoreModule {}

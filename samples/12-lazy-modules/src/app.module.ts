import { Module } from 'bunavel';
import { ApiModule } from './api/api.module';
import { CoreModule } from './core/core.module';

// ReportsModule is not in any imports list: that is what keeps it lazy.
@Module({
  imports: [CoreModule, ApiModule],
})
export class AppModule {}

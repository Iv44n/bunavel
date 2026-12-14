import { Module } from 'bunavel';
import { VisitsModule } from './visits/visits.module';

@Module({
  imports: [VisitsModule],
})
export class AppModule {}

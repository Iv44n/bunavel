import { Module } from 'bunavel';
import { BookingsModule } from './bookings/bookings.module';

@Module({
  imports: [BookingsModule],
})
export class AppModule {}

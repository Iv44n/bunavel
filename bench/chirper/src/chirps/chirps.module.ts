import { Module } from 'bunavel';
import { ChirpsController } from './chirps.controller';
import { ChirpsRepository } from './chirps.repository';
import { ChirpsService } from './chirps.service';

@Module({
  controllers: [ChirpsController],
  providers: [ChirpsRepository, ChirpsService],
})
export class ChirpsModule {}
